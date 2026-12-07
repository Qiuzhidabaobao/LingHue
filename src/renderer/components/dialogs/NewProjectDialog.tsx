import { useEffect, useMemo, useRef, useState } from 'react';
import type { CreateProjectOptions, Edition } from '@shared/types';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { LaunchDialog } from '../launch/LaunchDialog';

/** Main-process defaults, mirrored so the dialog still opens if `home` IPC fails. */
const FALLBACK_JAVA = '1.21.4';
const FALLBACK_BEDROCK = '1.21.0';

/** Folder names cannot contain these characters on Windows. */
function sanitize(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '').trim();
}

/** Sorted, de-duplicated version ids for a dropdown. */
function versionIds(list: Array<{ id: string; order: number }> | undefined, current: string): string[] {
  const ids = (list ?? []).slice().sort((a, b) => b.order - a.order).map((entry) => entry.id);
  if (current && !ids.includes(current)) ids.unshift(current);
  return ids;
}

interface NewProjectDialogProps {
  onClose(): void;
}

export function NewProjectDialog({ onClose }: NewProjectDialogProps): React.ReactElement {
  const appInfo = useProjectStore((s) => s.appInfo);
  const versions = useProjectStore((s) => s.versions);
  const createProject = useProjectStore((s) => s.createProject);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [workMode, setWorkMode] = useState<Edition>('java');
  const [javaVersion, setJavaVersion] = useState(FALLBACK_JAVA);
  const [bedrockVersion, setBedrockVersion] = useState(FALLBACK_BEDROCK);
  const [minJava, setMinJava] = useState(FALLBACK_JAVA);
  const [maxJava, setMaxJava] = useState(FALLBACK_JAVA);
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Preferences arrive asynchronously; never clobber a value the user already touched.
  const javaTouched = useRef(false);
  const bedrockTouched = useRef(false);
  const rangeTouched = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void api.home
      .get()
      .then((state) => {
        if (cancelled) return;
        const prefJava = state.preferences.defaultJavaVersion || FALLBACK_JAVA;
        const prefBedrock = state.preferences.defaultBedrockVersion || FALLBACK_BEDROCK;
        if (!javaTouched.current) {
          setJavaVersion(prefJava);
          if (!rangeTouched.current) {
            setMinJava(prefJava);
            setMaxJava(prefJava);
          }
        }
        if (!bedrockTouched.current) setBedrockVersion(prefBedrock);
      })
      .catch((err) => {
        console.warn('[launch] 读取新建项目默认版本失败，使用内置默认值', err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const javaIds = useMemo(() => versionIds(versions?.java, javaVersion), [versions, javaVersion]);
  const bedrockIds = useMemo(() => versionIds(versions?.bedrock, bedrockVersion), [versions, bedrockVersion]);

  /** pack_format is derived from the selected Java versions. */
  const supportedFormats = useMemo(() => {
    const lookup = (id: string): number | null =>
      versions?.java.find((entry) => entry.id === id)?.packFormat ?? null;
    const min = lookup(minJava);
    const max = lookup(maxJava);
    if (min === null || max === null) return null;
    return min <= max ? { min, max } : { min: max, max: min };
  }, [versions, minJava, maxJava]);

  const defaultDir = appInfo?.documentsPath ?? '';
  const baseDir = (location.trim() || defaultDir).replace(/[\\/]+$/, '');
  const displayDir = baseDir.replace(/\\/g, '/');
  const cleanName = sanitize(name);

  const changeJavaVersion = (value: string): void => {
    javaTouched.current = true;
    setJavaVersion(value);
    if (!rangeTouched.current) {
      setMinJava(value);
      setMaxJava(value);
    }
  };

  const changeMinJava = (value: string): void => {
    rangeTouched.current = true;
    setMinJava(value);
  };

  const changeMaxJava = (value: string): void => {
    rangeTouched.current = true;
    setMaxJava(value);
  };

  const browse = async (): Promise<void> => {
    try {
      const dir = await api.dialog.chooseDirectory('选择项目保存位置');
      if (!dir) return;
      setLocation(dir);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const create = async (): Promise<void> => {
    if (busy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('请填写材质包名称');
      return;
    }
    if (!cleanName) {
      setError('名称包含无效字符，请修改后重试');
      return;
    }
    if (!baseDir) {
      setError('无法确定默认项目位置，请点击「浏览」选择文件夹');
      return;
    }

    setBusy(true);
    setError(null);
    const options: CreateProjectOptions = { workMode };
    if (description.trim()) options.description = description.trim();
    if (workMode === 'java') {
      options.javaVersion = javaVersion;
      if (supportedFormats) options.supportedFormats = supportedFormats;
    } else {
      options.bedrockVersion = bedrockVersion;
    }

    const ok = await createProject(`${baseDir}/${cleanName}`, trimmedName, options);
    setBusy(false);
    if (ok) onClose();
    else setError('创建失败：目标文件夹可能已存在，请更换名称或位置');
  };

  const submitOnEnter = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') void create();
  };

  return (
    <LaunchDialog
      title="新建项目"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="lh-launch-dialog-btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="lh-launch-dialog-btn"
            disabled={busy}
            onClick={() => void create()}
          >
            创建项目
          </button>
        </>
      }
    >
      <div className="lh-launch-dialog-cols">
        <div className="lh-launch-dialog-field">
          <label className="lh-launch-dialog-label" htmlFor="lh-new-project-name">
            材质包名称
          </label>
          <input
            id="lh-new-project-name"
            className="lh-launch-dialog-input"
            autoFocus
            value={name}
            placeholder="我的材质包"
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={submitOnEnter}
          />
        </div>
        <div className="lh-launch-dialog-field">
          <label className="lh-launch-dialog-label" htmlFor="lh-new-project-description">
            材质包介绍
          </label>
          <input
            id="lh-new-project-description"
            className="lh-launch-dialog-input"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            onKeyDown={submitOnEnter}
          />
        </div>
      </div>

      <div className="lh-launch-dialog-section">工作模式</div>
      <div className="lh-launch-dialog-mode-row">
        <div className="lh-launch-dialog-mode-switch" role="group" aria-label="工作模式">
          <button
            type="button"
            className={`lh-launch-dialog-mode-btn${workMode === 'java' ? ' is-active' : ''}`}
            aria-pressed={workMode === 'java'}
            onClick={() => setWorkMode('java')}
          >
            Java
          </button>
          <button
            type="button"
            className={`lh-launch-dialog-mode-btn${workMode === 'bedrock' ? ' is-active' : ''}`}
            aria-pressed={workMode === 'bedrock'}
            onClick={() => setWorkMode('bedrock')}
          >
            基岩
          </button>
        </div>
        <span className="lh-launch-dialog-mode-hint">
          未选择时默认使用最新 Java 版本；创建后可在工作区顶部切换工作模式。
        </span>
      </div>

      <div className="lh-launch-dialog-section">初始项目版本</div>
      <div className="lh-launch-dialog-inline lh-launch-dialog-initial">
        {workMode === 'java' && (
          <div className="lh-launch-dialog-version-group">
            <label className="lh-launch-dialog-vlabel" htmlFor="lh-new-project-java">
              java
            </label>
            <select
              id="lh-new-project-java"
              className="lh-launch-dialog-select"
              value={javaVersion}
              onChange={(event) => changeJavaVersion(event.target.value)}
            >
              {javaIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
            <span className="lh-launch-dialog-hint">此项会决定参考包使用的游戏版本</span>
          </div>
        )}

        {workMode === 'bedrock' && (
          <div className="lh-launch-dialog-version-group">
            <label className="lh-launch-dialog-vlabel" htmlFor="lh-new-project-bedrock">
              基岩
            </label>
            <select
              id="lh-new-project-bedrock"
              className="lh-launch-dialog-select"
              value={bedrockVersion}
              onChange={(event) => {
                bedrockTouched.current = true;
                setBedrockVersion(event.target.value);
              }}
            >
              {bedrockIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
            <span className="lh-launch-dialog-hint">此项会决定基岩版参考包与导出目标版本</span>
          </div>
        )}
      </div>

      {workMode === 'java' ? (
        <>
          <div className="lh-launch-dialog-section">内置兼容包版本</div>
          <div className="lh-launch-dialog-inline lh-launch-dialog-compat">
            <span className="lh-launch-dialog-vlabel">java</span>
            <div className="lh-launch-dialog-range">
              <label className="lh-launch-dialog-range-label" htmlFor="lh-new-project-min-java">
                最低版本
              </label>
              <select
                id="lh-new-project-min-java"
                className="lh-launch-dialog-range-select"
                value={minJava}
                onChange={(event) => changeMinJava(event.target.value)}
              >
                {javaIds.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
              <label className="lh-launch-dialog-range-label" htmlFor="lh-new-project-max-java">
                最高版本
              </label>
              <select
                id="lh-new-project-max-java"
                className="lh-launch-dialog-range-select"
                value={maxJava}
                onChange={(event) => changeMaxJava(event.target.value)}
              >
                {javaIds.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </div>
            <span className="lh-launch-dialog-hint">此项会内置兼容包\创建后可新增</span>
            <span
              className="lh-launch-dialog-plus-wrap"
              title="创建后可在 设置 → 版本兼容 中新增"
            >
              <button
                type="button"
                className="lh-launch-dialog-plus"
                disabled
                title="创建后可在 设置 → 版本兼容 中新增"
                aria-label="新增兼容包版本（创建后可用）"
              >
                +
              </button>
            </span>
          </div>
        </>
      ) : (
        <div className="lh-launch-dialog-compat-note">
          基岩模式不使用 Java 兼容范围；版本兼容由 <code>manifest.json</code> 的{' '}
          <code>min_engine_version</code> 决定。
        </div>
      )}

      <div className="lh-launch-dialog-section">项目位置</div>
      <div className="lh-launch-dialog-location">
        <input
          className="lh-launch-dialog-input lh-launch-dialog-grow"
          value={location}
          placeholder="留空会在默认位置创建"
          onChange={(event) => {
            setLocation(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={submitOnEnter}
        />
        <button type="button" className="lh-launch-dialog-btn lh-launch-dialog-browse" onClick={() => void browse()}>
          浏览
        </button>
      </div>

      <div className="lh-launch-dialog-note">
        <div>当前会在{displayDir || '默认位置'}中创建项目</div>
        <div>项目会以 minecraft 默认材质包结构创建文件目录</div>
      </div>

      {error && <div className="lh-launch-dialog-error">{error}</div>}
    </LaunchDialog>
  );
}
