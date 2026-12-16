import { DocumentViewer } from '@/components/Documents';
import type { DocumentSummary } from '@/shared/types';
import { Root } from './Root';

/** Trang /tai-lieu/<slug>: mở thẳng bộ xem tài liệu; đóng (✕ / Esc) → về Kho tài liệu. */
export default function DocumentPage(props: { url: string; doc: DocumentSummary }) {
  const close = () => {
    // vào từ Kho tài liệu của website → quay lại đúng chỗ (giữ bộ lọc); vào từ ngoài (Google, Zalo…) → mở Kho tài liệu
    if (document.referrer.startsWith(`${window.location.origin}/tai-lieu`) && window.history.length > 1) window.history.back();
    else window.location.href = '/tai-lieu';
  };
  return <Root url={props.url}><DocumentViewer d={props.doc} onClose={close} /></Root>;
}
