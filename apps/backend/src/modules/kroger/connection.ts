/**
 * Each user's Kroger sign-in for the cart (Phase 7 T2): starting and
 * finishing it, whether it's linked, disconnecting, and handing a valid
 * access token to the code that sends a cart (T5).
 *
 * - A sign-in is the authorization-code flow with PKCE (S256). Its state and
 *   verifier are 32 random bytes each. The pending sign-in keeps only the
 *   state's SHA-256 and the verifier sealed, one per user (a new one replaces
 *   the last), and is used once: finishing deletes it whatever the outcome,
 *   and one older than KROGER_SIGN_IN_MAX_AGE_MS fails.
 * - It's found by the state's hash and the session's user together, so a
 *   state from one user's sign-in can't finish another's. It links nothing
 *   for a user who has turned Kroger off since starting it, and Disconnect
 *   deletes it, so a callback that arrives after either fails.
 * - Tokens are sealed (lib/token-cipher.ts) under the user's id and the
 *   field's name.
 * - Refreshes are serialized per user: an in-process lock, and a
 *   compare-and-swap on the stored refresh token for other processes. The
 *   loser of either reads the stored tokens again. The rotated refresh token
 *   is saved before the new access token is used, since Kroger has spent the
 *   old one.
 * - A link needs signing in again (`needsRelink`) when Kroger answers a
 *   refresh with `invalid_grant` and no other process saves new tokens within
 *   REFRESH_RACE_GRACE_MS, or its stored tokens no longer open (the key was
 *   lost or changed). Kroger being down, or refusing the app's own
 *   credentials, leaves it linked: reconnecting can't fix either.
 *
 * Logs carry outcomes and reasons only: never a code, state, verifier or
 * token. Each line names its outcome, for Phase 8's counts.
 */
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import type { KrogerConnectionStatus, KrogerReturnTo, KrogerSignInOutcome } from "@todo-app/shared/kroger-connection";
import type { ObjectId } from "mongodb";

import {
  KROGER_SIGN_IN_MAX_AGE_MS,
  krogerSignInsCollection,
  krogerTokensCollection,
  type KrogerTokenDocument,
} from "../../db/collections";
import { isKrogerAuthError, type KrogerUserClient, type KrogerUserTokens } from "../../lib/adapters/kroger";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import type { OnSkipped } from "../../lib/stored-documents";
import { isTokenCipherError, tokenAad, type TokenCipher } from "../../lib/token-cipher";
import { hashToken } from "../../lib/tokens";
import { getProfile } from "../profile/service";

/** An access token with less than this left is refreshed before it's used. */
export const ACCESS_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * How long a refresh that Kroger refused with `invalid_grant` waits for
 * another process to save new tokens before it calls the link needsRelink.
 * Kroger may have spent the refresh token for another process (a second
 * replica, or a deploy's overlap) that hasn't saved yet. That save comes one
 * seal and one write after Kroger answers, so the wait is generous, and only a
 * link that really needs signing in again pays it.
 */
export const REFRESH_RACE_GRACE_MS = 2000;

/** How often that wait reads the stored refresh token again. */
const REFRESH_RACE_POLL_MS = 100;

const STATE_BYTES = 32;
const VERIFIER_BYTES = 32;

/** What the service logs through: Fastify's logger fits, and tests pass a recorder. */
export type ConnectionLog = {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn: (fields: Record<string, unknown>, message: string) => void;
};

export type KrogerConnection = {
  status: KrogerConnectionStatus;
  /** When the account was linked; null with no link. */
  linkedAt: Date | null;
};

export type SignInCallback = { code?: string; state?: string; error?: string };

export type SignInResult = {
  outcome: KrogerSignInOutcome;
  /** Where the sign-in asked to return; null when no pending sign-in was found. */
  returnTo: KrogerReturnTo | null;
};

export type KrogerLinkErrorKind =
  /** The user has no Kroger link (never connected, or disconnected). */
  | "notLinked"
  /** The link needs signing in again. */
  | "needsRelink"
  /** Kroger didn't answer the refresh, or refused the app's own request. The link is left as it was. */
  | "unavailable";

const LINK_MESSAGES: Record<KrogerLinkErrorKind, string> = {
  notLinked: "Kroger isn't connected",
  needsRelink: "Kroger needs you to sign in again",
  unavailable: "Kroger isn't answering right now",
};

export class KrogerLinkError extends Error {
  readonly kind: KrogerLinkErrorKind;

  constructor(kind: KrogerLinkErrorKind) {
    super(LINK_MESSAGES[kind]);
    this.name = "KrogerLinkError";
    this.kind = kind;
  }
}

export function isKrogerLinkError(error: unknown, kind?: KrogerLinkErrorKind): error is KrogerLinkError {
  return error instanceof KrogerLinkError && (kind === undefined || error.kind === kind);
}

export interface KrogerConnections {
  /** Starts a sign-in, replacing any the user has pending, and gives Kroger's sign-in page for it. */
  startSignIn(userId: ObjectId, returnTo: KrogerReturnTo, log?: ConnectionLog): Promise<{ authorizeUrl: string }>;
  /**
   * Finishes the sign-in the callback names, for the session's user (null
   * with no session). It fails, linking nothing, for a user who has turned
   * Kroger off.
   */
  finishSignIn(userId: ObjectId | null, callback: SignInCallback, log?: ConnectionLog): Promise<SignInResult>;
  getConnection(userId: ObjectId, log?: ConnectionLog): Promise<KrogerConnection>;
  /**
   * Deletes the user's tokens and any sign-in they have pending, so a
   * callback still on its way links nothing. Kroger has no revoke endpoint
   * that we know of.
   */
  disconnect(userId: ObjectId, log?: ConnectionLog): Promise<void>;
  /**
   * Runs `fn` with a valid access token: one with under
   * ACCESS_TOKEN_REFRESH_MARGIN_MS left, or any with `forceRefresh` (after
   * Kroger refused it), is refreshed first. Throws KrogerLinkError for no
   * link, a link that needs signing in again, or a refresh Kroger didn't
   * answer; `fn`'s own errors pass through. A refresh, once started, runs to
   * the end and is saved whatever the caller does, since stopping it midway
   * could spend the refresh token without keeping its replacement.
   */
  withAccessToken<T>(
    userId: ObjectId,
    fn: (accessToken: string) => Promise<T>,
    options?: { forceRefresh?: boolean; log?: ConnectionLog },
  ): Promise<T>;
}

export type KrogerConnectionsOptions = {
  user: KrogerUserClient;
  cipher: TokenCipher;
  /** The callback registered with Kroger (config/kroger-cart.ts). */
  redirectUri: string;
  log: ConnectionLog;
  /** Test seam: the clock. */
  now?: () => Date;
  /** Test seam: how long an `invalid_grant` waits for another process's save. REFRESH_RACE_GRACE_MS by default. */
  refreshGraceMs?: number;
};

type OpenTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** The stored, sealed refresh token: what a later write compares against. */
  refreshTokenEnc: string;
};

function randomUrlToken(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * Runs tasks with the same key one after another, in the order asked. A
 * failed task doesn't stop the next.
 */
function createKeyedLock() {
  const tails = new Map<string, Promise<void>>();
  return function withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    const run = previous.then(task);
    const tail = run.then(
      () => {},
      () => {},
    );
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}

export function createKrogerConnections(options: KrogerConnectionsOptions): KrogerConnections {
  const { user, cipher, redirectUri } = options;
  const now = options.now ?? (() => new Date());
  const refreshGraceMs = options.refreshGraceMs ?? REFRESH_RACE_GRACE_MS;
  const withLock = createKeyedLock();

  function seal(userId: ObjectId, tokens: KrogerUserTokens) {
    return {
      accessTokenEnc: cipher.seal(tokens.accessToken, tokenAad(userId, "accessToken")),
      refreshTokenEnc: cipher.seal(tokens.refreshToken, tokenAad(userId, "refreshToken")),
    };
  }

  /**
   * Marks a link as needing a new sign-in, only if its refresh token is still
   * `seenEnc`: a link another process has just refreshed, or the user has
   * just reconnected, is left alone. Whether it was still `seenEnc`.
   */
  async function markNeedsRelink(
    userId: ObjectId,
    seenEnc: string,
    reason: "invalidGrant" | "undecryptable",
    log: ConnectionLog,
  ): Promise<boolean> {
    const result = await krogerTokensCollection().updateOne(
      { userId, refreshTokenEnc: seenEnc },
      { $set: { status: "needsRelink", updatedAt: now() } },
    );
    if (result.modifiedCount > 0) log.warn({ reason }, "Kroger link needs relink");
    return result.matchedCount > 0;
  }

  /**
   * The user's stored tokens, opened. No record is `notLinked`, and one marked
   * `needsRelink` is that. One whose tokens don't open is marked so (the
   * cipher's error never leaves here), unless it changed meanwhile, in which
   * case it's read once more.
   */
  async function storedTokens(userId: ObjectId, log: ConnectionLog): Promise<OpenTokens> {
    for (let attempt = 1; ; attempt++) {
      const record = await krogerTokensCollection().findOne({ userId });
      if (!record) throw new KrogerLinkError("notLinked");
      if (record.status !== "linked") throw new KrogerLinkError("needsRelink");
      try {
        return {
          accessToken: cipher.open(record.accessTokenEnc, tokenAad(userId, "accessToken")),
          refreshToken: cipher.open(record.refreshTokenEnc, tokenAad(userId, "refreshToken")),
          expiresAt: record.accessTokenExpiresAt.getTime(),
          refreshTokenEnc: record.refreshTokenEnc,
        };
      } catch (error) {
        if (!isTokenCipherError(error)) throw error;
        const marked = await markNeedsRelink(userId, record.refreshTokenEnc, "undecryptable", log);
        if (marked || attempt >= 2) throw new KrogerLinkError("needsRelink");
      }
    }
  }

  /**
   * Whether the user's stored refresh token stops being `seenEnc` (replaced,
   * or the link deleted) within `refreshGraceMs`. Read at once, then every
   * REFRESH_RACE_POLL_MS. Wall time, not `now`: the wait is real whatever the
   * clock seam says.
   */
  async function replacedWithinGrace(userId: ObjectId, seenEnc: string): Promise<boolean> {
    const deadline = Date.now() + refreshGraceMs;
    for (;;) {
      const unchanged = await krogerTokensCollection().countDocuments(
        { userId, refreshTokenEnc: seenEnc },
        { limit: 1 },
      );
      if (unchanged === 0) return true;
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await sleep(Math.min(REFRESH_RACE_POLL_MS, left));
    }
  }

  /** A refresh, after any other for this user in this process, of the tokens the caller last saw. */
  function refreshTokens(userId: ObjectId, seen: OpenTokens, log: ConnectionLog): Promise<OpenTokens> {
    return withLock(userId.toHexString(), async () => {
      const current = await storedTokens(userId, log);
      // Another refresh finished while this one waited (or the user reconnected): its tokens are as fresh.
      if (current.refreshTokenEnc !== seen.refreshTokenEnc) return current;

      let fresh: KrogerUserTokens;
      try {
        fresh = await user.refresh(current.refreshToken);
      } catch (error) {
        if (!isKrogerAuthError(error)) throw error;
        if (error.kind === "invalidGrant") {
          // Another process's refresh may have spent the token sent here, and its save not landed yet: only a
          // token still stored once the wait is over is spent for good. The mark is a compare-and-swap too, for a
          // save that lands between the last read and it.
          if (
            !(await replacedWithinGrace(userId, current.refreshTokenEnc)) &&
            (await markNeedsRelink(userId, current.refreshTokenEnc, "invalidGrant", log))
          ) {
            log.info({ outcome: "invalidGrant" }, "Kroger token refresh");
            throw new KrogerLinkError("needsRelink");
          }
          log.info({ outcome: "lostRace" }, "Kroger token refresh");
          return storedTokens(userId, log);
        }
        log.warn({ outcome: "unavailable" }, "Kroger token refresh");
        throw new KrogerLinkError("unavailable");
      }

      // Saved before the new access token is used. Compared on the refresh token alone, not the status: a link
      // another process marked needsRelink meanwhile (its own refresh lost to this one at Kroger) is linked again,
      // since these tokens are good.
      const at = now();
      const sealed = seal(userId, fresh);
      const expiresAt = new Date(at.getTime() + fresh.expiresInSeconds * 1000);
      const result = await krogerTokensCollection().updateOne(
        { userId, refreshTokenEnc: current.refreshTokenEnc },
        { $set: { ...sealed, accessTokenExpiresAt: expiresAt, status: "linked", refreshedAt: at, updatedAt: at } },
      );
      if (result.matchedCount === 0) {
        // Another process saved first, or the user disconnected or reconnected: read what's there now.
        log.info({ outcome: "lostRace" }, "Kroger token refresh");
        return storedTokens(userId, log);
      }
      log.info({ outcome: "refreshed" }, "Kroger token refresh");
      return {
        accessToken: fresh.accessToken,
        refreshToken: fresh.refreshToken,
        expiresAt: expiresAt.getTime(),
        refreshTokenEnc: sealed.refreshTokenEnc,
      };
    });
  }

  /** Writes `write`, trying once more if a unique index refused it: two at once can both try to insert. */
  async function upsertOnce(write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      await write();
    }
  }

  return {
    async startSignIn(userId, returnTo, log = options.log) {
      const state = randomUrlToken(STATE_BYTES);
      const verifier = randomUrlToken(VERIFIER_BYTES);
      const document = {
        userId,
        stateHash: hashToken(state),
        verifierEnc: cipher.seal(verifier, tokenAad(userId, "verifier")),
        returnTo,
        createdAt: now(),
      };
      await upsertOnce(() => krogerSignInsCollection().replaceOne({ userId }, document, { upsert: true }));
      log.info({ returnTo }, "Kroger sign-in started");
      return { authorizeUrl: user.authorizeUrl({ state, codeChallenge: s256(verifier), redirectUri }) };
    },

    async finishSignIn(userId, callback, log = options.log) {
      const finish = (outcome: KrogerSignInOutcome, reason: string, returnTo: KrogerReturnTo | null): SignInResult => {
        log.info({ outcome, reason }, "Kroger sign-in finished");
        return { outcome, returnTo };
      };
      if (!userId) return finish("failed", "noSession", null);
      if (!callback.state) return finish("failed", "noState", null);

      // Found and deleted at once, so it's used once even when the callback arrives twice.
      const pending = await krogerSignInsCollection().findOneAndDelete({
        stateHash: hashToken(callback.state),
        userId,
      });
      if (!pending) return finish("failed", "unknownState", null);
      const { returnTo } = pending;
      if (now().getTime() - pending.createdAt.getTime() > KROGER_SIGN_IN_MAX_AGE_MS) {
        return finish("failed", "expired", returnTo);
      }
      // Connect refuses a user who turned Kroger off, but they may have turned it off since (in another tab, or
      // while on Kroger's page). Checked before the code is spent, so Kroger grants nothing either.
      const onSkipped: OnSkipped = ({ kind, id, error }) => {
        log.warn({ kind, id, err: error }, `Left a stored ${kind} that fails its schema out of the Kroger sign-in`);
      };
      if ((await getProfile(userId, onSkipped)).krogerOptOut) return finish("failed", "optedOut", returnTo);
      if (callback.error !== undefined) {
        return finish(callback.error === "access_denied" ? "declined" : "failed", "kroger", returnTo);
      }
      if (!callback.code) return finish("failed", "noCode", returnTo);

      let verifier: string;
      try {
        verifier = cipher.open(pending.verifierEnc, tokenAad(userId, "verifier"));
      } catch (error) {
        // Sealed under another key: the server restarted with a new one (fake mode) between the start and now.
        if (!isTokenCipherError(error)) throw error;
        return finish("failed", "undecryptable", returnTo);
      }

      let tokens: KrogerUserTokens;
      try {
        tokens = await user.exchangeCode({ code: callback.code, codeVerifier: verifier, redirectUri });
      } catch (error) {
        if (!isKrogerAuthError(error)) throw error;
        return finish("failed", error.kind, returnTo);
      }

      const at = now();
      const linked: Omit<KrogerTokenDocument, "_id" | "userId"> = {
        ...seal(userId, tokens),
        accessTokenExpiresAt: new Date(at.getTime() + tokens.expiresInSeconds * 1000),
        status: "linked",
        linkedAt: at,
        refreshedAt: null,
        updatedAt: at,
      };
      await upsertOnce(() => krogerTokensCollection().updateOne({ userId }, { $set: linked }, { upsert: true }));
      return finish("linked", "linked", returnTo);
    },

    async getConnection(userId, log = options.log) {
      const record = await krogerTokensCollection().findOne({ userId });
      if (!record) return { status: "none", linkedAt: null };
      if (record.status !== "linked") return { status: "needsRelink", linkedAt: record.linkedAt };
      try {
        cipher.open(record.refreshTokenEnc, tokenAad(userId, "refreshToken"));
      } catch (error) {
        if (!isTokenCipherError(error)) throw error;
        // Whether or not this write lands (a refresh may have just replaced the tokens), these don't open.
        await markNeedsRelink(userId, record.refreshTokenEnc, "undecryptable", log);
        return { status: "needsRelink", linkedAt: record.linkedAt };
      }
      return { status: "linked", linkedAt: record.linkedAt };
    },

    async disconnect(userId, log = options.log) {
      // The pending sign-in first: a callback still on its way then finds none, and links nothing.
      await krogerSignInsCollection().deleteOne({ userId });
      const { deletedCount } = await krogerTokensCollection().deleteOne({ userId });
      log.info({ outcome: deletedCount > 0 ? "disconnected" : "notLinked" }, "Kroger disconnected");
    },

    async withAccessToken(userId, fn, { forceRefresh = false, log = options.log } = {}) {
      let tokens = await storedTokens(userId, log);
      if (forceRefresh || tokens.expiresAt - now().getTime() < ACCESS_TOKEN_REFRESH_MARGIN_MS) {
        tokens = await refreshTokens(userId, tokens, log);
      }
      return fn(tokens.accessToken);
    },
  };
}
