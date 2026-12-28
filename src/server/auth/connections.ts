import type { Id } from '../../shared/types';

interface Connection {
  userId: Id;
  tokenId: Id | undefined;
  close: () => void;
  /** Checks again what the stream's user may see, closing it when they lost it; for a change kept outside the canvas docs. */
  refresh: (() => void | Promise<void>) | undefined;
  /** The hash of the browser session the stream was opened with; none for a token's. */
  sessionHash: string | undefined;
}

/** Which open live-update streams belong to whom, so taking away access can end them too. */
export class Connections {
  private readonly open = new Set<Connection>();

  /** Returns the function that forgets the stream again, for when it ends by itself. */
  track(
    userId: Id,
    tokenId: Id | undefined,
    close: () => void,
    refresh?: () => void | Promise<void>,
    sessionHash?: string,
  ): () => void {
    const connection = { userId, tokenId, close, refresh, sessionHash };
    this.open.add(connection);
    return () => this.open.delete(connection);
  }

  /**
   * Closes every stream of the user; with `except`, those opened with that session go on (R14: changing your own
   * password ends your other sessions, not the one you changed it in), and so do token streams, which a password change
   * doesn't touch.
   */
  closeUser(userId: Id, opts: { except?: string } = {}): void {
    const { except } = opts;
    this.closeWhere(
      (c) => c.userId === userId && (except === undefined || (c.tokenId === undefined && c.sessionHash !== except)),
    );
  }

  closeToken(tokenId: Id): void {
    this.closeWhere((c) => c.tokenId === tokenId);
  }

  /** Asks every stream of the user that can check again to do so, after a change of their organisation admin flag. */
  refresh(userId: Id): void {
    for (const connection of this.open) {
      if (connection.userId !== userId || !connection.refresh) continue;
      const failed = (e: unknown) => console.error(`could not refresh a stream of user ${userId}`, e);
      try {
        void Promise.resolve(connection.refresh()).catch(failed);
      } catch (e) {
        failed(e);
      }
    }
  }

  private closeWhere(matches: (c: Connection) => boolean) {
    for (const connection of this.open) {
      if (!matches(connection)) continue;
      this.open.delete(connection);
      try {
        connection.close();
      } catch (e) {
        console.error(`could not close a stream of user ${connection.userId}`, e);
      }
    }
  }
}
