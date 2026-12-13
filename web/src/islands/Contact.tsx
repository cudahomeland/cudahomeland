import Page from '@/views/lien-he/page';
import { Root } from './Root';

export default function Contact(props: { url: string; params?: Record<string, string> }) {
  return <Root {...props}><Page /></Root>;
}
