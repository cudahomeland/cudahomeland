import Page from '@/views/cao-tang/page';
import { Root } from './Root';

export default function Highrise(props: { url: string; params?: Record<string, string> }) {
  return <Root {...props}><Page /></Root>;
}
