import { accountKindOf } from '../shared/accounts';
import { CommandError } from '../shared/commands';
import type { Id } from '../shared/types';
import type { AccountStorage } from './storage/backend';

/**
 * A user an access list is given must be an account that isn't a viewer (R12); `noun` says which list. Asked by the
 * board and canvas stores in the queue turn. Users are never deleted, only disabled, so this can't go stale.
 */
export async function checkListedUser(
  accounts: Pick<AccountStorage, 'getUser'>,
  userId: Id,
  noun: 'board admin' | 'named editor' | 'canvas admin',
): Promise<void> {
  const user = await accounts.getUser(userId);
  if (!user) throw new CommandError('invalid', `no user "${userId}"`);
  if (accountKindOf(user) === 'viewer') throw new CommandError('invalid', `a viewer can't be a ${noun}`);
}
