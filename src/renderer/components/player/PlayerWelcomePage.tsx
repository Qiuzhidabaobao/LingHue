import { usePlayerStore } from '../../store/playerStore';
import { useProjectStore } from '../../store/projectStore';
import { PlayerHeader } from './PlayerHeader';
import '../launch/launch.css';
import './playerWelcome.css';

/**
 * Player-mode welcome page. Its only action is importing resource packs; it
 * deliberately offers no project, settings or recent-file controls.
 */
export function PlayerWelcomePage(): React.ReactElement {
  const importing = usePlayerStore((s) => s.importing);
  const importDialog = usePlayerStore((s) => s.importDialog);
  const error = usePlayerStore((s) => s.error);
  const appVersion = useProjectStore((s) => s.appInfo?.appVersion);

  return (
    <div className="lh-player lh-player-welcome-page">
      <PlayerHeader />

      <main className="lh-player-welcome-main">
        <section className="lh-player-welcome-card" aria-labelledby="lh-player-welcome-title">
          <p className="lh-player-eyebrow">玩家模式</p>
          <h1 id="lh-player-welcome-title" className="lh-player-welcome-title">
            导入材质包，开始混搭
          </h1>
          <p className="lh-player-welcome-copy">
            把已经下载好的 Java 材质包拖进来，或一次选择多个 ZIP 与文件夹。导入后在图鉴里自由挑选并组合内容。
          </p>

          <div className="lh-player-dropzone">
            <svg
              className="lh-player-dropzone-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 3v11" />
              <path d="m7.5 10 4.5 4.5 4.5-4.5" />
              <path d="M4 16v2.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V16" />
            </svg>
            <p className="lh-player-dropzone-title">拖入材质包到这里</p>
            <p className="lh-player-dropzone-hint">支持 ZIP 与文件夹 · 可一次拖入多个</p>
          </div>

          <div className="lh-launch-actions lh-player-welcome-actions">
            <button
              type="button"
              className="lh-launch-btn"
              onClick={() => void importDialog('archive')}
              disabled={importing}
            >
              {importing ? '正在导入…' : '导入材质包'}
            </button>
            <button
              type="button"
              className="lh-launch-btn"
              onClick={() => void importDialog('folder')}
              disabled={importing}
            >
              导入文件夹
            </button>
          </div>

          {importing && (
            <p className="lh-player-welcome-status" role="status" aria-live="polite">
              正在复制到本机玩家工作区，请稍候…
            </p>
          )}

          {error && (
            <p className="lh-player-welcome-error" role="status">
              {error}
            </p>
          )}

          <p className="lh-player-welcome-note">导入后只会复制到本机玩家工作区，不会修改原始材质包。</p>
        </section>
      </main>

      <footer className="lh-launch-footer">
        {appVersion ? `LingHue · 玩家模式 ${appVersion}` : 'LingHue · 玩家模式'}
      </footer>
    </div>
  );
}
