/**
 * SQLite 索引库（T5.1 / T5.2）。
 *
 * 只存**索引与元数据**：卡片名、规范版本、版本指针、审计摘要、事件日志。
 * 卡片正文永远不在这里 —— 正文字节在 blob 仓库、版本图在 Git 裸仓库。
 * 因此即使库损坏，凭 Git 仓库 + blob 也能把数据恢复出来（`tcs-server repair` 后续可加）。
 */

import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import type { AuditSummary } from '@tcs/shared';

import { ALL_CARDS, scopeSql, type CardScope } from './card-scope.js';
import { backfillUserUids } from './user-uid.js';

export type VersionKind = 'upload' | 'update' | 'rollback' | 'import';

/**
 * 卡片 ID 的来源（F11 / T9.7）。
 *
 *   · `client` —— 客户端/用户指定的 ID（v0.1.1 起的唯一新增方式）；
 *   · `auto`   —— 服务端自动发号（`slug-6位hex`），仅供**旧版客户端**上传时兼容；
 *   · `legacy` —— v0.1.1 之前入库的卡片（迁移时统一打上这个标记）。
 *
 * 为什么要在库里记一列，而不是靠格式猜：
 * `slug-abcdef` 这种形状用户完全可以手填。若用正则推断，一张新建的卡会被
 * 显示成"遗留卡片"，而"遗留"在界面上意味着"ID 是自动生成的、别指望它稳定"——
 * 给用户的信息就错了。事实就该记在库里。
 */
export type CardIdSource = 'client' | 'auto' | 'legacy';

export interface CardRow {
  id: string;
  /** 见 {@link CardIdSource}；迁移前的老行由 ALTER TABLE 的默认值补成 `legacy` */
  id_source: CardIdSource;
  /** 归属账户（T10.3）。空串 = 尚未归属，迁移会划给首账户 */
  owner_id: string;
  /** 归属仓库（T10.6）。空串 = 尚未归属，迁移会划给该账户的默认仓库 */
  repo_id: string;
  name: string;
  spec: string;
  spec_version: string;
  creator: string;
  tags_json: string;
  source_filename: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version_count: number;
  latest_seq: number | null;
  latest_commit: string | null;
  latest_sha256: string | null;
  latest_size: number | null;
  latest_message: string | null;
  latest_at: string | null;
  parse_warnings_json: string;
  audit_sha256: string | null;
  audit_error: string | null;
  audit_generated_at: string | null;
  audit_error_count: number | null;
  audit_warning_count: number | null;
  audit_info_count: number | null;
  audit_exportable: number | null;
  /** 卡面 blob 摘要（v0.1.7 修订二）；null = 这张卡没有卡面，导出走默认兜底链 */
  face_sha256: string | null;
  /** 卡面字节数（给客户端估算下载量；也是 blob 完整性的一次交叉校验） */
  face_size: number | null;
  /** 卡面 MIME（`image/png` / `image/jpeg` / `image/webp`）；null = 无卡面 */
  face_mime: string | null;
  /** 卡面最后更新时间；换卡面不改 `updated_at`（那是"内容变了"的时间） */
  face_updated_at: string | null;
}

export interface VersionRow {
  card_id: string;
  seq: number;
  commit_sha: string;
  blob_sha256: string;
  audit_sha256: string | null;
  audit_error: string | null;
  byte_size: number;
  message: string;
  author: string;
  kind: VersionKind;
  parent_commit: string | null;
  created_at: string;
  audit_generated_at: string | null;
  audit_error_count: number | null;
  audit_warning_count: number | null;
  audit_info_count: number | null;
  audit_exportable: number | null;
  meta_json: string;
  /** 内容被清除的时间（F13.3）；null = 内容仍在 */
  pruned_at?: string | null;
  /** 谁清除的（用户名 / `legacy` / `system`） */
  pruned_by?: string | null;
}

export interface NewVersionRow {
  cardId: string;
  seq: number;
  commit: string;
  blobSha256: string;
  auditSha256: string | null;
  auditError: string | null;
  byteSize: number;
  message: string;
  author: string;
  kind: VersionKind;
  parentCommit: string | null;
  createdAt: string;
  auditSummary: AuditSummary | null;
  auditGeneratedAt: string | null;
  meta?: Record<string, unknown>;
}

export interface EventRow {
  id: number;
  at: string;
  level: 'info' | 'warn' | 'error';
  action: string;
  card_id: string | null;
  detail: string;
  /** 操作者（账户名 / `legacy` / `system`）。老事件为 null */
  actor: string | null;
  /** 事件发生时的卡片归属（purge 后仍能按它看到这条记录） */
  owner_id?: string | null;
  /** 操作来源 IP（已按 trustProxy 还原）。老事件与系统任务为 null */
  ip: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL,
  username_key TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_key ON users(username_key);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  id_source TEXT NOT NULL DEFAULT 'legacy',
  owner_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT '',
  spec_version TEXT NOT NULL DEFAULT '',
  creator TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  source_filename TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  version_count INTEGER NOT NULL DEFAULT 0,
  latest_seq INTEGER,
  latest_commit TEXT,
  latest_sha256 TEXT,
  latest_size INTEGER,
  latest_message TEXT,
  latest_at TEXT,
  parse_warnings_json TEXT NOT NULL DEFAULT '[]',
  audit_sha256 TEXT,
  audit_error TEXT,
  audit_generated_at TEXT,
  audit_error_count INTEGER,
  audit_warning_count INTEGER,
  audit_info_count INTEGER,
  audit_exportable INTEGER
);
CREATE INDEX IF NOT EXISTS idx_cards_updated ON cards(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cards_name ON cards(name);
-- 注意：owner_id 的索引【不能】写在这里。
-- 老库的 cards 表没有 owner_id 列（它是 T10.3 才加的，靠 ensureColumn 补），
-- 而 CREATE TABLE IF NOT EXISTS 对已存在的表什么都不做 —— 于是这条
-- CREATE INDEX 会在补列【之前】执行并抛 "no such column: owner_id"，
-- 整个服务起不来。索引改在构造函数里、ensureColumn 之后建。

CREATE TABLE IF NOT EXISTS versions (
  card_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  commit_sha TEXT NOT NULL,
  blob_sha256 TEXT NOT NULL,
  audit_sha256 TEXT,
  audit_error TEXT,
  byte_size INTEGER NOT NULL,
  message TEXT NOT NULL,
  author TEXT NOT NULL,
  kind TEXT NOT NULL,
  parent_commit TEXT,
  created_at TEXT NOT NULL,
  audit_generated_at TEXT,
  audit_error_count INTEGER,
  audit_warning_count INTEGER,
  audit_info_count INTEGER,
  audit_exportable INTEGER,
  meta_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (card_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_versions_card ON versions(card_id, seq DESC);
CREATE INDEX IF NOT EXISTS idx_versions_commit ON versions(commit_sha);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  level TEXT NOT NULL,
  action TEXT NOT NULL,
  card_id TEXT,
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_events_at ON events(at DESC);

-- ── 账户会话与登录限速（T10.4）────────────────────────────
--
-- 会话表就是"吊销列表"：revoked_at 非 null 即失效。
-- **必须落库**：服务端是 Windows 服务，升级/重启/崩溃都会重建进程；
-- 放内存里等于重启即全量复活吊销，那等于没有吊销。
--
-- refresh_hash 存 sha256 不存原文：库文件泄露时也换不出新令牌。
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  refresh_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoke_reason TEXT,
  last_seen_at TEXT,
  user_agent TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  device_id TEXT NOT NULL DEFAULT '',
  device_name TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_refresh ON sessions(refresh_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, created_at DESC);

-- 登录失败计数。同样落库：内存里的锁会被"重启服务"清掉，
-- 而重启恰恰是攻击者最想要的效果。
CREATE TABLE IF NOT EXISTS login_attempts (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  first_at TEXT NOT NULL,
  locked_until TEXT,
  PRIMARY KEY (kind, key)
);

-- 一次性临时密码（2026-11-25，运维兜底）。
--
-- 场景：用户忘了密码，联系运维。运维在面板上给他生成一个临时密码，
-- 用户拿「UID + 临时密码」在客户端**只能做一件事：改密码**。
--
-- ## 为什么不是"运维直接设一个新密码告诉他"
--
-- 那样运维就知道了用户的最终密码（等于运维能长期冒充用户），
-- 而且用户往往不会再去改一次。临时密码的价值就在于**它会失效**：
--
-- --   登录 / 调 API    ✘ 不行（这张表不产生会话）
--   改密码           ✔ 唯一用途
--   用一次           ✘ 用完即废
--   过期             ✘ 默认 30 分钟后失效
-- --
-- ## 存哈希不存原文
--
-- 与 refresh token 同一条纪律：库文件泄露时不能反推出可用的凭证。
-- code_prefix 只用于面板上认"是哪一次生成的"，泄露它无法还原密码。
CREATE TABLE IF NOT EXISTS password_tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  code_prefix TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_password_tickets_user ON password_tickets(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_password_tickets_hash ON password_tickets(code_hash);

-- ── 仓库与仓库令牌（T10.6）──────────────────────────────
-- 层级：账户 → 仓库（多）→ 卡片（不限）。
-- 仓库名**在账户内唯一**（唯一索引建在 owner_id+name_key），
-- 不是全局唯一：两个人各有一个叫 default 的仓库是最自然的事。
CREATE TABLE IF NOT EXISTS repos (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_repos_owner_name ON repos(owner_id, name_key) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_repos_owner ON repos(owner_id, created_at ASC);

-- 仓库令牌。token_hash 是 sha256 原文；**永不**存原文。
-- token_prefix 只是给人看的（列表里认出是哪一把），泄露它无法还原令牌。
CREATE TABLE IF NOT EXISTS repo_tokens (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  repo_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT,
  revoke_reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_repo_tokens_hash ON repo_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_repo_tokens_owner ON repo_tokens(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_repo_tokens_repo ON repo_tokens(repo_id, created_at DESC);

-- ── 邀请码（v0.1.7 新增）────────────────────────────────────
--
-- 用途：auth.registerMode = 'invite' 时，注册必须填一张有效邀请码。
-- 每张码最多 3 次、最长 15 天 —— 这两个上限写在 InviteStore 的常量里，
-- 不落成列，因为它们是产品口径而不是每张码可调的参数。
--
-- code_key 独立于 code 的原因：用户手打会带空格/连字符/小写，
-- 查询要走规范化键才能用上唯一索引（在 SQL 里 UPPER(REPLACE(...)) 用不上索引）。
--
-- ⚠ 这张表不能带外键指向 users：码是发给"还没成为用户的人"的，
-- 创建者可能后来被注销（created_by 故意不设外键，只做审计线索）。
--
-- ⚠ 注意：这段是 TS 模板字符串里的 SQL，**注释里不要写反引号** ——
-- 反引号会提前结束模板，报一堆"',' expected"（本轮踩过一次）。
CREATE TABLE IF NOT EXISTS invite_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  code_key TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 3,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  revoked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_codes_key ON invite_codes(code_key);
CREATE INDEX IF NOT EXISTS idx_invite_codes_created ON invite_codes(created_at DESC);
`;

/**
 * 给已存在的表补列（SQLite 没有 `ADD COLUMN IF NOT EXISTS`）。
 *
 * 为什么需要它：`CREATE TABLE IF NOT EXISTS` 对**已经建好的表**什么都不做，
 * 所以只改 SCHEMA 里的建表语句，老库不会得到新列 —— 而服务是以 Windows 服务
 * 长期驻留的，升级 MSI 后用的是同一份 ProgramData 库，这一步不能省。
 * 默认值要把**老数据的语义**写对：`id_source` 的默认是 `legacy`，
 * 于是所有迁移前入库的卡片自动被标成"遗留"，无需额外的回填脚本。
 */
function ensureColumn(handle: Database.Database, table: string, column: string, ddl: string): void {
  const columns = handle.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (columns.some((item) => item.name === column)) return;
  handle.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

export class Db {
  readonly handle: Database.Database;

  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true });
    this.handle = new Database(file);
    this.handle.pragma('journal_mode = WAL');
    this.handle.pragma('foreign_keys = ON');
    this.handle.pragma('synchronous = FULL');
    this.handle.exec(SCHEMA);
    // v0.1.1（T9.7）：卡片 ID 从"服务端发号"改为"客户端指定"，需要记录来源以区分遗留卡
    ensureColumn(this.handle, 'cards', 'id_source', "id_source TEXT NOT NULL DEFAULT 'legacy'");
    // v0.1.2（T10.3）：账户体系。默认空串表示"尚未归属"——迁移会把这类卡片
    // 一次性划给首账户。**不能**给一个假的默认 owner，否则"没归属"与
    // "归错人"再也分不开（迁移脚本会以为已经处理过）。
    ensureColumn(this.handle, 'cards', 'owner_id', "owner_id TEXT NOT NULL DEFAULT ''");
    this.handle.exec('CREATE INDEX IF NOT EXISTS idx_cards_owner ON cards(owner_id, updated_at DESC)');
    // v0.1.2（T10.6）：卡片归属仓库。默认空串 = "尚未归属"，
    // 老库迁移时统一划到该账户的默认仓库。
    //
    // 与 owner_id 同样的道理：索引**不能**写进 SCHEMA 常量 ——
    // 老库的 cards 表在这行执行之前还没有 repo_id 列。
    ensureColumn(this.handle, 'cards', 'repo_id', "repo_id TEXT NOT NULL DEFAULT ''");
    this.handle.exec('CREATE INDEX IF NOT EXISTS idx_cards_repo ON cards(repo_id, updated_at DESC)');

    /*
     * v0.1.7 修订二：卡面资产（每张卡 0..1 张封面图）。
     *
     * 为什么放 cards 表而不是新建一张表：
     *   · 关系是 1..0-1（一张卡要么有卡面要么没有），表的开销换不来任何东西；
     *   · 查询永远跟着卡走（列表要显示卡面、导出要取卡面），同表免一次 JOIN。
     *
     * 为什么默认是 NULL 而不是空串：**"没有卡面"是一个有意义的状态**
     * （导出时走默认卡面兜底链），而空串是个假摘要 —— 拿它去 BlobStore
     * 会被 SHA256_PATTERN 拦下并报 BLOB_CORRUPTED，把一个正常状态变成错误。
     *
     * 换卡面**不进版本历史**（用户明确要求"换卡面 ≠ 新版本"）：它只改这四列，
     * 外加一条审计事件。版本 blob 保持纯 JSON 不变。
     */
    ensureColumn(this.handle, 'cards', 'face_sha256', 'face_sha256 TEXT');
    ensureColumn(this.handle, 'cards', 'face_size', 'face_size INTEGER');
    ensureColumn(this.handle, 'cards', 'face_mime', 'face_mime TEXT');
    ensureColumn(this.handle, 'cards', 'face_updated_at', 'face_updated_at TEXT');

    // v0.1.2（T10.18 / F13.3）：版本内容清除（prune）。
    //
    // 为什么是"打标记"而不是 DELETE 行：versions 是链式结构（parent_commit），
    // 删掉中间一行会让 diff 与回滚的链路断开 —— 而用户要的只是"这段内容别再留着"，
    // 不是"假装这次提交不存在"。所以保留 seq/时间/操作者/commit，只把正文与
    // sha256 清掉并记下谁清的、什么时候清的。
    ensureColumn(this.handle, 'versions', 'pruned_at', 'pruned_at TEXT');
    ensureColumn(this.handle, 'versions', 'pruned_by', 'pruned_by TEXT');

    // v0.1.2（T10.18 / F13.1）：事件表补"谁"和"从哪来"。
    //
    // 之前只有动作与目标，没有操作者 —— 多账户之后，"某张卡被删了"却不记是谁删的，
    // 等于没有审计。IP 用于事后追溯（配合 trustProxy 解析出的有效地址）。
    ensureColumn(this.handle, 'events', 'actor', 'actor TEXT');
    ensureColumn(this.handle, 'events', 'ip', 'ip TEXT');
    /*
     * 事件也要记下"这张卡当时归谁"。
     *
     * 为什么不能只靠 card_id 反查：purge 之后卡片行**没了**，而"谁在什么时候
     * 彻底删了这张卡"恰恰是最该被看到的审计记录 —— 只靠子查询限定可见范围，
     * 这条记录会在 purge 的瞬间一起消失。2026-10-23 的测试正是在这里红的
     * （`事件流里缺少 card.purge`）。
     *
     * 老的卡片级事件 owner_id 为 NULL，仍然走原来的子查询回退。
     */
    ensureColumn(this.handle, 'events', 'owner_id', 'owner_id TEXT');
    this.handle.exec('CREATE INDEX IF NOT EXISTS idx_events_owner ON events(owner_id, id DESC)');

    /*
     * 功能：给登录会话补设备标识，让「同一台手机重新登录」能顶掉旧会话。
     *
     * 注意事项：老库的行是空串，登录时可回退到 IP + User-Agent 去重；
     *   不要给空串编一个假 ID，否则所有历史会话会互相顶掉。
     *
     * 踩过的坑：只按 IP + UA 去重时，同一出口 IP 下同版本 WebView 会被当成
     *   同一台设备，而同一台手机换网络/换 UA 又会堆出多行 —— 用户 2026-11-28
     *   报的「同一个设备出现多个设备」。
     */
    ensureColumn(this.handle, 'sessions', 'device_id', "device_id TEXT NOT NULL DEFAULT ''");
    ensureColumn(this.handle, 'sessions', 'device_name', "device_name TEXT NOT NULL DEFAULT ''");

    /*
     * v0.1.3（F2）：用户对外标识 `uid`。
     *
     * 为什么不能继续只用 `id`：`id` 是内部主键（uuid），而且用户名可改、可重名
     * （见下面补号的注释），治理与审计需要一个**稳定锚点**来回指"同一个人"。
     *
     * 默认值给空串是刻意的：`ALTER TABLE ... ADD COLUMN` 不能带非常量默认值，
     * 而既有行必须在同一次启动里补齐 —— 所以补号在下面显式做，并断言不留空串。
     * 不给"看起来像 uid"的假默认（如 'usr_unknown'）：那会让补号逻辑误以为
     * 已处理过，所有老账户从此共用一个 uid。
     */
    ensureColumn(this.handle, 'users', 'uid', "uid TEXT NOT NULL DEFAULT ''");
    backfillUserUids(this.handle);
    // 唯一索引必须在补号之后建：先建会因为多行空串直接失败。
    this.handle.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_uid ON users(uid)');
  }

  close(): void {
    this.handle.close();
  }

  insertCard(row: CardRow): void {
    this.handle
      .prepare(
        `INSERT INTO cards (
          id, id_source, owner_id, repo_id, name, spec, spec_version, creator, tags_json, source_filename, created_at, updated_at,
          deleted_at, version_count, latest_seq, latest_commit, latest_sha256, latest_size, latest_message,
          latest_at, parse_warnings_json, audit_sha256, audit_error, audit_generated_at,
          audit_error_count, audit_warning_count, audit_info_count, audit_exportable
        ) VALUES (
          @id, @id_source, @owner_id, @repo_id, @name, @spec, @spec_version, @creator, @tags_json, @source_filename, @created_at, @updated_at,
          @deleted_at, @version_count, @latest_seq, @latest_commit, @latest_sha256, @latest_size, @latest_message,
          @latest_at, @parse_warnings_json, @audit_sha256, @audit_error, @audit_generated_at,
          @audit_error_count, @audit_warning_count, @audit_info_count, @audit_exportable
        )`,
      )
      .run(row);
  }

  /**
   * 取单张卡（T10.8：带可见范围）。
   *
   * 范围条件写进 SQL 的 WHERE。**这是"归属不匹配一律 404"的实现方式**：
   * 不属于本凭证的卡在这一层就等同于"不存在"，上层拿到的永远是同一个
   * `undefined`，因此不可能因为"多一个分支"而露出存在性。
   */
  getCard(
    id: string,
    options: { includeDeleted?: boolean; scope?: CardScope } = {},
  ): CardRow | undefined {
    const where = ['id = @id'];
    const params: Record<string, unknown> = { id };
    if (!options.includeDeleted) where.push('deleted_at IS NULL');
    const scoped = scopeSql(options.scope ?? ALL_CARDS);
    if (scoped.clause !== '') where.push(scoped.clause);
    Object.assign(params, scoped.params);

    const row = this.handle
      .prepare(`SELECT * FROM cards WHERE ${where.join(' AND ')}`)
      .get(params) as CardRow | undefined;
    return row;
  }

  /**
   * 只改卡面四列（v0.1.7 修订二）。
   *
   * **不动 `updated_at`** —— 那是"卡的内容变了"的时间，列表按它排序。
   * 换封面不改内容，如果把它也刷新，用户会看到一张明明没改过设定的卡
   * 跳到列表最前面；更糟的是"最近修改"这个判据整体失真。
   */
  setCardFace(
    cardId: string,
    face: { sha256: string | null; size: number | null; mime: string | null; at: string },
  ): void {
    this.handle
      .prepare(
        `UPDATE cards SET
          face_sha256 = @sha256,
          face_size = @size,
          face_mime = @mime,
          face_updated_at = @at
        WHERE id = @cardId`,
      )
      .run({ cardId, sha256: face.sha256, size: face.size, mime: face.mime, at: face.at });
  }

  updateCardFromLatest(cardId: string, version: NewVersionRow, meta: { name: string; updatedAt: string }): void {
    this.handle
      .prepare(
        `UPDATE cards SET
          name = @name,
          updated_at = @updatedAt,
          version_count = @seq,
          latest_seq = @seq,
          latest_commit = @commit,
          latest_sha256 = @blobSha256,
          latest_size = @byteSize,
          latest_message = @message,
          latest_at = @createdAt,
          audit_sha256 = @auditSha256,
          audit_error = @auditError,
          audit_generated_at = @auditGeneratedAt,
          audit_error_count = @errorCount,
          audit_warning_count = @warningCount,
          audit_info_count = @infoCount,
          audit_exportable = @exportable
        WHERE id = @cardId`,
      )
      .run({
        cardId,
        name: meta.name,
        updatedAt: meta.updatedAt,
        seq: version.seq,
        commit: version.commit,
        blobSha256: version.blobSha256,
        byteSize: version.byteSize,
        message: version.message,
        createdAt: version.createdAt,
        auditSha256: version.auditSha256,
        auditError: version.auditError,
        auditGeneratedAt: version.auditGeneratedAt,
        errorCount: version.auditSummary?.error ?? null,
        warningCount: version.auditSummary?.warning ?? null,
        infoCount: version.auditSummary?.info ?? null,
        exportable: version.auditSummary ? (version.auditSummary.exportable ? 1 : 0) : null,
      });
  }

  /**
   * 列表查询（T10.8：带可见范围）。
   *
   * `scope` 走 `scopeSql()` 生成的条件，与"不存在"共享同一条路径 ——
   * 所以不属于本凭证的卡在这里**根本不会出现**，而不是取出来再过滤掉。
   */
  listCards(options: {
    q?: string;
    limit: number;
    offset: number;
    includeDeleted?: boolean;
    scope?: CardScope;
  }): CardRow[] {
    const where: string[] = [];
    const params: Record<string, unknown> = { limit: options.limit, offset: options.offset };
    if (!options.includeDeleted) where.push('deleted_at IS NULL');
    if (options.q && options.q.trim() !== '') {
      where.push('(name LIKE @q OR id LIKE @q)');
      params['q'] = `%${options.q.trim()}%`;
    }
    const scoped = scopeSql(options.scope ?? ALL_CARDS);
    if (scoped.clause !== '') where.push(scoped.clause);
    Object.assign(params, scoped.params);

    const sql = `SELECT * FROM cards ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY updated_at DESC, id ASC LIMIT @limit OFFSET @offset`;
    return this.handle.prepare(sql).all(params) as CardRow[];
  }

  countCards(options: { q?: string; includeDeleted?: boolean; scope?: CardScope } = {}): number {
    const where: string[] = [];
    const params: Record<string, unknown> = {};
    if (!options.includeDeleted) where.push('deleted_at IS NULL');
    if (options.q && options.q.trim() !== '') {
      where.push('(name LIKE @q OR id LIKE @q)');
      params['q'] = `%${options.q.trim()}%`;
    }
    const scoped = scopeSql(options.scope ?? ALL_CARDS);
    if (scoped.clause !== '') where.push(scoped.clause);
    Object.assign(params, scoped.params);

    const sql = `SELECT COUNT(*) AS n FROM cards ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
    return (this.handle.prepare(sql).get(params) as { n: number }).n;
  }

  /**
   * 软删除。
   *
   * **只写 `deleted_at`，不碰 `updated_at`** —— 删除不是内容变更。第一版把两者
   * 一起写了，于是「删除 → 恢复」之后卡片的 updated_at 变成删除时刻，它会跳到
   * 「最近修改」最前面，让用户以为自己刚编辑过（测试实测：恢复后 updated_at
   * 从 …184Z 变成 …233Z）。同一个道理已经在 T10.6 决策里写过：归属变更不动
   * updated_at；删除/恢复同属"生命周期"而非"内容"。
   */
  softDelete(cardId: string, at: string): boolean {
    const result = this.handle
      .prepare('UPDATE cards SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(at, cardId);
    return result.changes > 0;
  }

  /**
   * 从回收站恢复（F13.2）。
   *
   * 刻意**不动 `updated_at`**：恢复只改变可见性，卡片内容一个字节都没变。
   * 若把 updated_at 刷新成现在，卡片会跳到"最近修改"列表最前面，
   * 让用户以为自己刚改过它 —— 与"归属变更不动 updated_at"是同一个道理。
   */
  restoreCard(cardId: string): boolean {
    const result = this.handle
      .prepare('UPDATE cards SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL')
      .run(cardId);
    return result.changes > 0;
  }

  /** 回收站里超过保留期的卡片（F13.2 的定时清理用） */
  listExpiredTrash(cutoffIso: string, limit = 500): string[] {
    const rows = this.handle
      .prepare('SELECT id FROM cards WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY deleted_at ASC LIMIT ?')
      .all(cutoffIso, limit) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  /**
   * 清除一个版本的内容（F13.3 prune）。
   *
   * 保留：seq / commit / 时间 / 作者 / message / kind / parent（链路不断）
   * 清掉：blob_sha256 / audit_sha256 / byte_size（正文没了）
   *
   * `byte_size` 归零而不是保留原值：它描述的是"这个版本的内容有多大"，
   * 内容已经没了还报 12 KB，任何按体积做的统计都会失真。
   */
  pruneVersion(cardId: string, seq: number, at: string, by: string): boolean {
    const result = this.handle
      .prepare(
        `UPDATE versions
            SET blob_sha256 = '', audit_sha256 = NULL, byte_size = 0, pruned_at = ?, pruned_by = ?
          WHERE card_id = ? AND seq = ? AND pruned_at IS NULL`,
      )
      .run(at, by, cardId, seq);
    return result.changes > 0;
  }

  /**
   * 改卡片归属仓库（F13.4）。
   *
   * **不动 `updated_at`**（T10.6 决策）：归属变更不是内容变更。
   * 如果刷新它，"最近修改"排序会把一次整理动作冒充成一次编辑。
   *
   * `ownerId` 只在校验后的跨账户移动时传：卡片进了别人的仓库，归属必须一起转，
   * 否则会出现"卡在甲的仓库里、`owner_id` 还是乙"这种两头都不一致的状态
   * （乙仍能看见它，甲在自己的仓库里看不到它 —— 测试实测过）。
   */
  moveCard(cardId: string, repoId: string, ownerId?: string): boolean {
    const result =
      ownerId === undefined
        ? this.handle.prepare('UPDATE cards SET repo_id = ? WHERE id = ?').run(repoId, cardId)
        : this.handle.prepare('UPDATE cards SET repo_id = ?, owner_id = ? WHERE id = ?').run(repoId, ownerId, cardId);
    return result.changes > 0;
  }

  /** 有多少个版本还引用这份 blob（purge 前必须查，blob 是按内容去重的） */
  countVersionsUsingBlob(sha256: string): number {
    if (sha256 === '') return 0;
    const row = this.handle
      .prepare('SELECT COUNT(*) AS n FROM versions WHERE blob_sha256 = ?')
      .get(sha256) as { n: number };
    return row.n;
  }

  hardDelete(cardId: string): void {
    const tx = this.handle.transaction((id: string) => {
      this.handle.prepare('DELETE FROM versions WHERE card_id = ?').run(id);
      this.handle.prepare('DELETE FROM cards WHERE id = ?').run(id);
    });
    tx(cardId);
  }

  insertVersion(row: NewVersionRow): void {
    this.handle
      .prepare(
        `INSERT INTO versions (
          card_id, seq, commit_sha, blob_sha256, audit_sha256, audit_error, byte_size, message, author,
          kind, parent_commit, created_at, audit_generated_at, audit_error_count, audit_warning_count,
          audit_info_count, audit_exportable, meta_json
        ) VALUES (
          @cardId, @seq, @commit, @blobSha256, @auditSha256, @auditError, @byteSize, @message, @author,
          @kind, @parentCommit, @createdAt, @auditGeneratedAt, @errorCount, @warningCount,
          @infoCount, @exportable, @metaJson
        )`,
      )
      .run({
        cardId: row.cardId,
        seq: row.seq,
        commit: row.commit,
        blobSha256: row.blobSha256,
        auditSha256: row.auditSha256,
        auditError: row.auditError,
        byteSize: row.byteSize,
        message: row.message,
        author: row.author,
        kind: row.kind,
        parentCommit: row.parentCommit,
        createdAt: row.createdAt,
        auditGeneratedAt: row.auditGeneratedAt,
        errorCount: row.auditSummary?.error ?? null,
        warningCount: row.auditSummary?.warning ?? null,
        infoCount: row.auditSummary?.info ?? null,
        exportable: row.auditSummary ? (row.auditSummary.exportable ? 1 : 0) : null,
        metaJson: JSON.stringify(row.meta ?? {}),
      });
  }

  listVersions(cardId: string, options: { limit?: number; offset?: number } = {}): VersionRow[] {
    return this.handle
      .prepare(
        `SELECT * FROM versions WHERE card_id = ? ORDER BY seq DESC LIMIT ? OFFSET ?`,
      )
      .all(cardId, options.limit ?? 200, options.offset ?? 0) as VersionRow[];
  }

  getVersion(cardId: string, seq: number): VersionRow | undefined {
    return this.handle
      .prepare('SELECT * FROM versions WHERE card_id = ? AND seq = ?')
      .get(cardId, seq) as VersionRow | undefined;
  }

  findVersionByCommit(cardId: string, commitPrefix: string): VersionRow | undefined {
    const rows = this.handle
      .prepare('SELECT * FROM versions WHERE card_id = ? AND commit_sha LIKE ? ORDER BY seq DESC')
      .all(cardId, `${commitPrefix.toLowerCase()}%`) as VersionRow[];
    return rows.length === 1 ? rows[0] : rows.length > 1 ? rows.find((row) => row.commit_sha === commitPrefix) : undefined;
  }

  countVersions(cardId: string): number {
    return (this.handle.prepare('SELECT COUNT(*) AS n FROM versions WHERE card_id = ?').get(cardId) as { n: number }).n;
  }

  /** 库内所有版本（用于统计与「无数据库恢复」校验） */
  allVersions(): VersionRow[] {
    return this.handle.prepare('SELECT * FROM versions ORDER BY card_id, seq').all() as VersionRow[];
  }

  appendEvent(event: {
    at: string;
    level: 'info' | 'warn' | 'error';
    action: string;
    cardId?: string | null;
    detail?: Record<string, unknown>;
    /** 操作者。不传则记为 null（老调用点保持原样，不编造一个名字） */
    actor?: string | null;
    ip?: string | null;
    /**
     * 事件发生时该卡属于谁。**卡片被物理删除后，这条记录仍然要能被它的主人看到**，
     * 所以归属必须存在事件上，不能只靠 card_id 反查（purge 之后行就没了）。
     */
    ownerId?: string | null;
  }): void {
    this.handle
      .prepare(
        'INSERT INTO events (at, level, action, card_id, detail, actor, ip, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        event.at,
        event.level,
        event.action,
        event.cardId ?? null,
        JSON.stringify(event.detail ?? {}),
        event.actor ?? null,
        event.ip ?? null,
        event.ownerId ?? null,
      );
  }

  /**
   * 事件流（T10.8：按可见范围过滤）。
   *
   * 事件里带 `card_id` 与 `action`（"谁对哪张卡做了什么"），不过滤的话
   * 账户 A 能从 /api/events 看到账户 B 的卡 id 与操作节奏 —— 与直接读卡片
   * 属于同一类泄露，只是绕了一层。这里用子查询限定到可见卡片集合。
   *
   * ## 没有 `card_id` 的事件要再分两类（2026-11-24）
   *
   * 原来一刀切"没有 card_id 就全体可见"，结果账户注销事件（`account.purge.*`）
   * 也落进这条通路。它带的是**别人的用户名 / uid / 操作者 / 来源 IP / 原因**：
   * 一个只有 `read` 权限的仓库令牌就能看到全站账户名录与治理动作。
   *
   * ```text
   *   运维事件（token 轮换、服务启停）    与任何账户内容无关，保持全体可见
   *   治理事件（account.*）              只给管理员，由调用方按身份传
   *                                      options.includeAdminEvents
   * ```
   *
   * 用 `action LIKE 'account.%'` 而不是逐个列 action：新增治理动作时
   * 只要遵循 `account.` 前缀命名，就自动归入受限集合，不会漏。
   */
  listEvents(
    limit = 50,
    scope: CardScope = ALL_CARDS,
    options: { includeAdminEvents?: boolean } = {},
  ): EventRow[] {
    const adminFlag = options.includeAdminEvents === true ? 1 : 0;
    const scoped = scopeSql(scope);
    if (scoped.clause === '') {
      return this.handle
        .prepare(
          `SELECT * FROM events
            WHERE card_id IS NOT NULL
               OR (action NOT LIKE 'account.%')
               OR @adminFlag = 1
            ORDER BY id DESC LIMIT @limit`,
        )
        .all({ limit, adminFlag }) as EventRow[];
    }

    /*
     * 两条通路合成一个可见集合：
     *   ① `owner_id` 直接匹配 —— 卡片已经被 purge 掉时仍然可见（purge 事件就是靠这条活着）；
     *   ② `owner_id IS NULL` 的老事件按卡片反查 —— 升级前的记录没有归属字段。
     *
     * `card_id IS NULL` 的运维事件（轮换令牌、服务启停）不涉及任何账户内容，保持全体可见；
     * 但 `account.*` 治理事件仍只给管理员（见上面 listEvents 的说明）。
     */
    const params: Record<string, unknown> = { limit, adminFlag, ...scoped.params };
    let ownerClause = '';
    if (scope.kind === 'unowned') {
      ownerClause = "owner_id = ''";
    } else if (scope.kind === 'owner') {
      ownerClause = 'owner_id = @scopeOwner';
    }
    const sql = `SELECT * FROM events
      WHERE (card_id IS NULL AND (action NOT LIKE 'account.%' OR @adminFlag = 1))
         OR ${ownerClause === '' ? '0' : ownerClause}
         OR (owner_id IS NULL AND card_id IN (SELECT id FROM cards WHERE ${scoped.clause}))
      ORDER BY id DESC LIMIT @limit`;
    return this.handle.prepare(sql).all(params) as EventRow[];
  }

  /**
   * 汇总（T10.8：按可见范围过滤）。
   *
   * 卡片数与版本数都要收窄 —— 只收窄卡片数、版本数照旧的话，
   * "总版本数"就成了一个能推出"别人有多少张卡"的侧信道。
   * `bytes` 同理（版本字节总和）。
   */
  totals(scope: CardScope = ALL_CARDS): { cards: number; versions: number; bytes: number } {
    const scoped = scopeSql(scope);
    if (scoped.clause === '') {
      const cards = (this.handle.prepare('SELECT COUNT(*) AS n FROM cards WHERE deleted_at IS NULL').get() as { n: number }).n;
      const versions = (this.handle.prepare('SELECT COUNT(*) AS n FROM versions').get() as { n: number }).n;
      const bytes = (this.handle.prepare('SELECT COALESCE(SUM(byte_size), 0) AS n FROM versions').get() as { n: number }).n;
      return { cards, versions, bytes };
    }

    const params = scoped.params;
    const cards = (
      this.handle
        .prepare(`SELECT COUNT(*) AS n FROM cards WHERE deleted_at IS NULL AND ${scoped.clause}`)
        .get(params) as { n: number }
    ).n;
    // 版本按"其卡片可见"来限定：子查询而不是 JOIN，避免 SUM 因 JOIN 重复计数
    const versions = (
      this.handle
        .prepare(
          `SELECT COUNT(*) AS n FROM versions WHERE card_id IN (SELECT id FROM cards WHERE ${scoped.clause})`,
        )
        .get(params) as { n: number }
    ).n;
    const bytes = (
      this.handle
        .prepare(
          `SELECT COALESCE(SUM(byte_size), 0) AS n FROM versions WHERE card_id IN (SELECT id FROM cards WHERE ${scoped.clause})`,
        )
        .get(params) as { n: number }
    ).n;
    return { cards, versions, bytes };
  }
}
