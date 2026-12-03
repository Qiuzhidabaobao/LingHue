// M7-① JSON round-trip panel: parse/serialize with unknown-field preservation.
// Runs independently of the form and the 3D viewport.

import { useEffect, useMemo, useState } from 'react';
import {
  type JavaModel,
  type BlockstateFile,
  mergeBlockstateWithRaw,
  mergeModelWithRaw,
  parseBlockstateJson,
  parseModelJson,
  serializeBlockstateWithRaw,
  serializeModelWithRaw,
} from '@shared/model/modelFormat';
import { useModelSession } from '../session';

const MODEL_KNOWN_KEYS = ['parent', 'textures', 'elements', 'display', 'ambientocclusion', 'gui_light'];
const BLOCKSTATE_KNOWN_KEYS = ['variants', 'multipart'];

function textForDocument(state: {
  kind: 'model' | 'blockstate' | null;
  model: JavaModel | null;
  blockstate: BlockstateFile | null;
  rawJson: unknown;
  sourceText: string;
}): string {
  if (state.kind === 'model' && state.model) return serializeModelWithRaw(state.model, state.rawJson);
  if (state.kind === 'blockstate' && state.blockstate) {
    return serializeBlockstateWithRaw(state.blockstate, state.rawJson);
  }
  return state.sourceText;
}

interface JsonAnalysis {
  valid: boolean;
  bytes: number;
  unknownKeys: string[];
  error?: string;
}

export function JsonPanel(): React.ReactElement {
  const path = useModelSession((s) => s.path);
  const kind = useModelSession((s) => s.kind);
  const model = useModelSession((s) => s.model);
  const blockstate = useModelSession((s) => s.blockstate);
  const rawJson = useModelSession((s) => s.rawJson);
  const sourceText = useModelSession((s) => s.sourceText);
  const applyJson = useModelSession((s) => s.applyJson);
  const save = useModelSession((s) => s.save);
  const saving = useModelSession((s) => s.saving);
  const loadNonce = useModelSession((s) => s.loadNonce);
  const rebuildNonce = useModelSession((s) => s.rebuildNonce);

  const [text, setText] = useState(() =>
    textForDocument({ kind, model, blockstate, rawJson, sourceText }),
  );
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Reload the editor content when the active document changes (not on every form edit).
  useEffect(() => {
    setText(textForDocument({ kind, model, blockstate, rawJson, sourceText }));
    setError(null);
    setMessage(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, kind, loadNonce, rebuildNonce]);

  const analysis = useMemo<JsonAnalysis>(() => {
    const bytes = new TextEncoder().encode(text).byteLength;
    if (!text.trim()) return { valid: false, bytes, unknownKeys: [] };
    try {
      const raw = JSON.parse(text) as unknown;
      const unknownKeys =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? Object.keys(raw as Record<string, unknown>).filter((key) =>
              kind === 'blockstate' ? !BLOCKSTATE_KNOWN_KEYS.includes(key) : !MODEL_KNOWN_KEYS.includes(key),
            )
          : [];
      if (kind === 'model') parseModelJson(raw);
      else parseBlockstateJson(raw);
      return { valid: true, bytes, unknownKeys };
    } catch (err) {
      return { valid: false, bytes, unknownKeys: [], error: (err as Error).message };
    }
  }, [text, kind]);

  const handleApply = (): void => {
    if (!analysis.valid) {
      setError(analysis.error ?? 'JSON 无效');
      setMessage(null);
      return;
    }
    const ok = applyJson(text);
    if (ok) {
      setError(null);
      setMessage('已应用到表单与 3D 视口（尚未写入项目文件）');
    } else {
      setError('应用失败：请检查 JSON 结构');
      setMessage(null);
    }
  };

  const handleSave = async (): Promise<void> => {
    if (!analysis.valid) {
      setError(analysis.error ?? 'JSON 无效');
      return;
    }
    if (!applyJson(text)) {
      setError('应用失败：请检查 JSON 结构');
      return;
    }
    const ok = await save();
    if (ok) {
      setError(null);
      setMessage('已写入项目文件');
    }
  };

  const regenerate = (): void => {
    const fromState =
      kind === 'model' && model
        ? JSON.stringify(mergeModelWithRaw(rawJson, model), null, 2)
        : kind === 'blockstate' && blockstate
          ? JSON.stringify(mergeBlockstateWithRaw(rawJson, blockstate), null, 2)
          : '';
    setText(fromState ? `${fromState}\n` : sourceText);
    setError(null);
    setMessage('已根据当前表单状态重新生成 JSON');
  };

  if (!path) {
    return <div className="lh-empty-note">从文件树选择 models/ 或 blockstates/ 下的 JSON 文件。</div>;
  }

  return (
    <div className="lh-mjson">
      <div className="lh-mjson-toolbar">
        <span className="lh-mono lh-mjson-path" title={path}>
          {path}
        </span>
        <span className={`lh-mchip ${analysis.valid ? 'ok' : 'bad'}`}>{analysis.valid ? 'JSON 合法' : 'JSON 有误'}</span>
        <span className="lh-mchip">{analysis.bytes} B</span>
        {analysis.valid && (
          <span className="lh-mchip" title={analysis.unknownKeys.join(', ')}>
            未知字段保留 {analysis.unknownKeys.length}
          </span>
        )}
        <div className="lh-toolbar-spacer" />
        <button className="lh-btn sm ghost" onClick={() => setText(sourceText)} title="恢复为磁盘上的原始文本">
          恢复原文
        </button>
        <button className="lh-btn sm ghost" onClick={regenerate}>
          由表单重新生成
        </button>
        <button className="lh-btn sm" onClick={handleApply} disabled={!analysis.valid}>
          应用并校验
        </button>
        <button className="lh-btn sm primary" onClick={() => void handleSave()} disabled={!analysis.valid || saving}>
          {saving ? '保存中…' : '保存到项目'}
        </button>
      </div>
      {error && <div className="lh-inline-error lh-mjson-message">{error}</div>}
      {!error && message && <div className="lh-mjson-message ok">{message}</div>}
      <textarea
        className="lh-mjson-text lh-mono"
        spellCheck={false}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setMessage(null);
          setError(null);
        }}
      />
      <div className="lh-mjson-footer">
        <span>
          M7-① 独立可运行：解析宽容（保留 overrides 等未知字段）、序列化按原 JSON 合并编辑字段。
          {analysis.valid ? ' 往返保持未知字段。' : ' 修正语法后可应用。'}
        </span>
        {analysis.unknownKeys.length > 0 && (
          <span className="lh-mono"> 保留：{analysis.unknownKeys.join('、')}</span>
        )}
      </div>
    </div>
  );
}
