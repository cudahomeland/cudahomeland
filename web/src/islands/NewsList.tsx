import Page from '@/views/tin-tuc/page';
import { Root } from './Root';

export default function NewsList(props: { url: string; params?: Record<string, string> }) {
  return <Root {...props}><Page /></Root>;
}
