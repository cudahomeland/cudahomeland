import Page from '@/views/tai-lieu/page';
import { Root } from './Root';

export default function Documents(props: { url: string; params?: Record<string, string> }) {
  return <Root {...props}><Page /></Root>;
}
