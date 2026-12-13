import Page from '@/views/properties/[id]/page';
import { Root } from './Root';

export default function Property(props: { url: string; params?: Record<string, string> }) {
  return <Root {...props}><Page /></Root>;
}
