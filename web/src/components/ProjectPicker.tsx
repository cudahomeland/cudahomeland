'use client';

/**
 * Chọn nhiều dự án bằng ô đánh dấu (Tin tức, Kho tài liệu). Không chọn dự án nào = mục chung.
 * extra: dự án đang gắn nhưng không còn trong danh sách (vd. đã lưu trữ) – vẫn hiện để bỏ chọn được.
 */
export function ProjectPicker({ projects, extra = [], value, onChange, noneLabel }: {
  projects: { id: string; name: string }[];
  extra?: { id: string; name: string }[];
  value: string[];
  onChange: (ids: string[]) => void;
  noneLabel: string;
}) {
  const options = [...projects, ...extra.filter((p) => !projects.some((x) => x.id === p.id))];
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="label">Thuộc dự án <span className="muted small">(chọn được nhiều dự án; không chọn = {noneLabel})</span>
      <div className="doc-projects">
        {options.length === 0 && <span className="muted small">Chưa có dự án.</span>}
        {options.map((p) => (
          <label key={p.id} className="doc-project">
            <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} />
            <span>{p.name}</span>
          </label>
        ))}
      </div>
      <span className="muted small">{value.length ? `Đã chọn ${value.length} dự án` : `${noneLabel} (không thuộc dự án nào)`}</span>
    </div>
  );
}
