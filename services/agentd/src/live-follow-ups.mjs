// A live admission is deliberately not restored from disk. A prior parent may
// already have incorporated a result manually, without a delivery proof.
export class LiveFollowUps {
  constructor({ snapshot, admit, warn = console.warn }) {
    this.snapshot = snapshot;
    this.admit = admit;
    this.warn = warn;
    this.live = new Set();
    this.pending = new Map();
  }
  register(run) {
    if (run.deliveryDisposition === 'follow_up' && run.runKey === `top:${run.runId}`) this.live.add(run);
  }
  complete(run, workflowChild = false) {
    if (workflowChild) {
      this.live.delete(run);
      this.pending.delete(run);
    } else if (this.live.has(run) && !this.pending.has(run)) {
      this.pending.set(run, 0);
      this.resume();
    }
  }
  cancel() {
    this.live.clear();
    this.pending.clear();
    clearTimeout(this.timer);
    this.timer = null;
  }
  resume(delay = 0) {
    if (!this.pending.size || this.timer) return;
    if (this.running) { this.again = true; return; }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
    this.timer.unref();
  }
  async flush() {
    if (this.running || !this.pending.size) return;
    this.running = true;
    this.again = false;
    let retry = false;
    try {
      const batch = [...this.pending.keys()];
      // A result file can precede process-terminal evidence. In particular a
      // workflow needs the correlated child ledger, not just its root status.
      const snapshot = await this.snapshot().catch(error => {
        this.warn(`[agentd] follow-up evidence unavailable: ${error.message}`);
        return null;
      });
      for (const run of batch) {
        if (!this.live.has(run)) continue;
        const proof = snapshot?.byDir.get(run.asyncDir);
        if (proof?.run_key !== run.runKey || proof.blocking || proof.execution_state !== 'terminal'
          || !['none', 'confirmed'].includes(proof.effects_state) || proof.delivery_state !== 'pending') {
          const attempts = this.pending.get(run) + 1;
          if (attempts < 4) { this.pending.set(run, attempts); retry = true; continue; }
          this.warn(`[agentd] follow-up ${run.runKey} retained: no terminal delivery proof`);
        } else {
          // Admission rechecks ownership and cancellation immediately before
          // starting Pi. Never retry an ambiguous send, even on rejection.
          try {
            const result = await this.admit(run, () => this.live.has(run));
            if (result === 'busy') break;
          } catch (error) {
            this.warn(`[agentd] follow-up ${run.runKey} retained: ${error.message}`);
          }
        }
        this.pending.delete(run);
        this.live.delete(run);
      }
    } finally {
      this.running = false;
      if (this.again || retry) this.resume(retry ? 1000 : 0);
    }
  }
}
