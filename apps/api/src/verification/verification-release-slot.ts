/**
 * user_verifications 的释放槽位。
 *
 * 唯一键是 (user_id, type, release_slot)：
 *   - 活行 slot 恒为 LIVE ⇒ 每对 (user, type) 至多一条活行（等价于原来的 UNIQUE(user_id,type)）；
 *   - 已释放行 slot 置为**自身 id** ⇒ 天然互不相同，可与活行共存。
 *
 * ⚠️ 独立成文件是为了让 tenant 模块能引用它而不依赖 verification service（避免循环依赖）。
 */
export const VERIFICATION_LIVE_SLOT = 'live';
