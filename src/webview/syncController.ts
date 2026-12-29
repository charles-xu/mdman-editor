/** Renderer-side half of the document sync contract. */
import { PROTOCOL_VERSION, type EditAck, type EditMessage, type EditReason } from '../shared/protocol';

export type Send = (message: EditMessage) => void;

const BURST_DEBOUNCE_MS = 400;

export class DocumentSyncController {
  private localRevision = 0;
  private documentVersion = 0;
  private pending: { editId: string; reason: EditReason } | null = null;
  private dirtyWhilePending = false;
  private timer: number | undefined;
  private applyingFromHost = false;
  private saveRequested = false;
  private retries = 0;
  /** Callbacks waiting for "nothing of ours is in flight". */
  private idleWaiters: Array<() => void> = [];

  constructor(
    private readonly viewGeneration: string,
    private readonly serialize: () => string,
    private readonly send: Send,
    private readonly onOutOfSync: (detail: string) => void,
    private readonly onSaveReady: () => void
  ) {}

  get baseDocumentVersion(): number {
    return this.documentVersion;
  }

  /** Called from the editor's `update` handler. */
  markDirty(): void {
    if (this.applyingFromHost) return;
    if (this.pending) {
      this.dirtyWhilePending = true;
      return;
    }
    const idle = this.timer === undefined;
    this.cancelTimer();
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      this.flush('typing');
    }, idle ? 0 : BURST_DEBOUNCE_MS);
  }

  /**
   * Ctrl+S entry point. Returns immediately; the host is told to save only once
   * the pipeline is empty.
   */
  requestSave(): void {
    this.saveRequested = true;
    this.settle();
  }

  /**
   * The host is about to save this document (or close the raw pane it owns).
   * Push everything we hold out NOW and call back only once it is all
   * acknowledged, so the bytes the host writes are the bytes on screen.
   *
   * Unlike `requestSave` this does not go through VS Code's save command - it
   * only guarantees the TextDocument is current. The host saves.
   */
  flushForHost(done: () => void): void {
    if (!this.pending && this.timer === undefined && !this.dirtyWhilePending) {
      done();
      return;
    }
    this.idleWaiters.push(done);
    this.cancelTimer();
    // With nothing in flight we serialize the CURRENT document right here, which
    // supersedes the pending "something changed" marker; leaving it set would
    // make `settle` send a second, identical edit and the host's save would
    // wait through an extra round trip for nothing. With an edit already in
    // flight the marker must stay: it is what tells `settle` the sent content
    // is stale and a fresh serialization has to follow before we answer.
    if (!this.pending) this.dirtyWhilePending = false;
    this.flush('save-policy');
  }

  flush(reason: EditReason): void {
    this.cancelTimer();
    if (this.pending) {
      // Something is already in flight. Its content was serialized from the
      // document as it was when it was sent; if the document changed since,
      // `markDirty` already set `dirtyWhilePending`, and `settle` will send a
      // second edit before releasing a save. Setting it here too would make
      // Ctrl+S (and every host flush) send a redundant identical document -
      // and, worse, an extra round trip the user waits through.
      return;
    }
    const content = this.serialize();
    this.localRevision += 1;
    const editId = `edit-${this.localRevision}-${Math.random().toString(36).slice(2, 8)}`;
    this.pending = { editId, reason };
    this.send({
      type: 'edit',
      protocolVersion: PROTOCOL_VERSION,
      editId,
      viewGeneration: this.viewGeneration,
      localRevision: this.localRevision,
      baseDocumentVersion: this.documentVersion,
      content,
      editReason: reason,
    });
  }

  handleAck(ack: EditAck): void {
    if (!this.pending || this.pending.editId !== ack.editId) return; // stale
    this.pending = null;
    this.documentVersion = ack.documentVersion;

    if (!ack.accepted) {
      this.retries += 1;
      if (this.retries > 2) {
        this.saveRequested = false;
        // Nothing of ours will reach the document: answer the host's flush
        // instead of leaving it waiting forever for an edit that was refused.
        this.releaseIdleWaiters();
        this.onOutOfSync('The editor could not write its changes back to the document.');
        return;
      }
      window.setTimeout(() => this.settle(), 150 * this.retries);
      return;
    }

    this.retries = 0;
    this.settle();
  }

  /**
   * Push queued work out, and fire the save once nothing is left in flight.
   * `dirtyWhilePending` and a live timer both count as "work remains".
   */
  private settle(): void {
    if (this.pending) return;
    if (this.dirtyWhilePending) {
      this.dirtyWhilePending = false;
      this.flush('typing');
      return;
    }
    if (this.timer !== undefined) return; // a burst is still coalescing
    if (this.saveRequested) {
      this.saveRequested = false;
      this.onSaveReady();
    }
    this.releaseIdleWaiters();
  }

  /** Fire everyone waiting on "our pipeline is empty", once. */
  private releaseIdleWaiters(): number {
    if (this.idleWaiters.length === 0) return 0;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const waiter of waiters) {
      try {
        waiter();
      } catch {
        // A host callback failing must not break the sync loop.
      }
    }
    return waiters.length;
  }

  /**
   * Apply content the host owns. Suppressed so the resulting `update` event is
   * not read as a new edit - that loop is what makes naive implementations
   * oscillate and reset the caret.
   */
  applyFromHost(content: string, documentVersion: number, apply: (content: string) => void): void {
    this.cancelTimer();
    this.applyingFromHost = true;
    try {
      apply(content);
    } finally {
      this.applyingFromHost = false;
    }
    this.documentVersion = documentVersion;
    // An external change invalidates any save that was waiting on our pipeline.
    if (this.saveRequested) {
      this.saveRequested = false;
      this.onSaveReady();
    }
  }

  isApplyingFromHost(): boolean {
    return this.applyingFromHost;
  }


  /** Teardown: content must leave even though the panel may die mid-flight. */
  pendingForTeardown(): { content: string; localRevision: number; baseDocumentVersion: number } | null {
    if (!this.pending && this.timer === undefined && !this.dirtyWhilePending) return null;
    this.cancelTimer();
    return {
      content: this.serialize(),
      localRevision: this.localRevision,
      baseDocumentVersion: this.documentVersion,
    };
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) {
      window.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
