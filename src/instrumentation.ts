/**
 * Next.js 服务启动钩子：在服务启动时安排一次「每日备份」。
 *
 * 只在 Node 运行时执行；用动态 import 引入备份模块，避免把 better-sqlite3
 * 带进 edge 运行时或构建期产物。备份本身通过 scheduleStartupBackup() 用
 * setImmediate + unref 放到后台，不会阻塞服务启动与端口监听。
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  try {
    const { scheduleStartupBackup } = await import('./lib/backup.js');
    scheduleStartupBackup();
  } catch (err) {
    console.warn(
      `[backup] 启动自动备份调度失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
