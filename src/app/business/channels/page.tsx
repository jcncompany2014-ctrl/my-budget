import { redirect } from 'next/navigation';

/** 매출 채널 is the 매출 구성 line of the P&L now. */
export default function ChannelsRedirect() {
  redirect('/business/pnl');
}
