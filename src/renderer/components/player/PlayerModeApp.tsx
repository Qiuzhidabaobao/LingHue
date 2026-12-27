import { useEffect } from 'react';
import { usePlayerStore } from '../../store/playerStore';
import { PlayerHeader } from './PlayerHeader';
import { PlayerWelcomePage } from './PlayerWelcomePage';
import { PlayerWorkspace } from './PlayerWorkspace';
import '../launch/launch.css';
import './playerWelcome.css';

/**
 * Player-mode entry UI. Bootstraps the player workspace once and routes between
 * the welcome (import) page, the first-load / failure states and the workspace.
 */
export function PlayerModeApp(): React.ReactElement {
  const state = usePlayerStore((s) => s.state);
  const loaded = usePlayerStore((s) => s.loaded);
  const loading = usePlayerStore((s) => s.loading);
  const error = usePlayerStore((s) => s.error);
  const refresh = usePlayerStore((s) => s.refresh);

  useEffect(() => {
    // The store guards against duplicate bootstraps (including StrictMode re-runs).
    void usePlayerStore.getState().bootstrap();
  }, []);

  if (state && state.packs.length > 0) return <PlayerWorkspace />;

  if (!loaded || (loading && !state)) {
    return (
      <div className="lh-player lh-player-state-page">
        <PlayerHeader />
        <main className="lh-player-state-main">
          <div className="lh-player-state" role="status" aria-live="polite">
            <span className="lh-player-spinner" aria-hidden="true" />
            <p className="lh-player-state-text">正在读取玩家工作区…</p>
          </div>
        </main>
      </div>
    );
  }

  if (loaded && error && !state) {
    return (
      <div className="lh-player lh-player-state-page">
        <PlayerHeader />
        <main className="lh-player-state-main">
          <div className="lh-player-state">
            <h1 className="lh-player-state-title">无法读取玩家工作区</h1>
            <p className="lh-player-state-detail">{error}</p>
            <button type="button" className="lh-launch-btn" onClick={() => void refresh()}>
              重试
            </button>
          </div>
        </main>
      </div>
    );
  }

  return <PlayerWelcomePage />;
}
