import Page from '@/views/page';
import { Root } from './Root';

export default function Home(props: { url: string; params?: Record<string, string> }) {
  return <Root {...props}><Page /></Root>;
}
