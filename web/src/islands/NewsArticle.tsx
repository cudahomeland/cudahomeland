import Page from '@/views/tin-tuc/[slug]/page';
import { Root } from './Root';

export default function NewsArticle(props: { url: string; params?: Record<string, string> }) {
  return <Root {...props}><Page /></Root>;
}
