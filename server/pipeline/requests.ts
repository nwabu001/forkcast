/**
 * Shares one forecast's model requests between its futures and keeps some back for the judge.
 * A future that finishes early gives its unused share to the ones that haven't started.
 */
export class RequestPool {
  private left: number; private waiting: number;
  constructor(total: number, futures: number, reserved: number) { this.left = total - reserved; this.waiting = futures; }

  claim(): number {
    const share = Math.max(1, Math.floor(this.left / Math.max(1, this.waiting)));
    this.waiting--; this.left -= share;
    return share;
  }
  /** `unused` is negative when retries went over the share. */
  giveBack(unused: number) { this.left += unused; }
}
