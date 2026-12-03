import { Modal } from '../ui/Modal';

const SHORTCUTS: Array<[string, string]> = [
  ['Ctrl + N', '新建项目'],
  ['Ctrl + O', '打开项目'],
  ['Ctrl + S', '保存项目'],
  ['Ctrl + Shift + S', '另存为'],
  ['Ctrl + E', '导出材质包'],
  ['Ctrl + Shift + K', '打快照'],
  ['Ctrl + Z / Ctrl + Shift + Z', '撤销 / 重做'],
  ['B / E / G / I', '铅笔 / 橡皮 / 填充 / 取色'],
  ['L / R / V', '直线 / 矩形 / 移动'],
  ['[ / ]', '减小 / 增大笔刷'],
  ['Alt + 点击', '取色'],
  ['空格 + 拖动', '平移画布'],
  ['Ctrl + 滚轮', '缩放画布'],
  ['← / →', '绘制队列上一个 / 下一个'],
  ['S', '绘制队列跳过'],
  ['Delete', '删除选中图层（贴图）'],
];

export function ShortcutsDialog({ onClose }: { onClose(): void }): React.ReactElement {
  return (
    <Modal
      title="快捷键"
      onClose={onClose}
      footer={
        <button className="lh-btn primary" onClick={onClose}>
          知道了
        </button>
      }
    >
      <table className="lh-table">
        <tbody>
          {SHORTCUTS.map(([key, label]) => (
            <tr key={key}>
              <td style={{ width: 230 }}>
                <span className="lh-kbd">{key}</span>
              </td>
              <td>{label}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
