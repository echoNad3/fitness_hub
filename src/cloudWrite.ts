export class CloudWriteConflictError extends Error {
  constructor() {
    super('Another device saved changes. Retry sync.')
    this.name = 'CloudWriteConflictError'
  }
}

type ConditionalCloudWriter = {
  update: (observed: string) => Promise<boolean>
  insert: () => Promise<boolean>
}

// The caller must read and back up a competing version before retrying. Never turn
// a missing row into a blind update or recreate a deleted row on a failed update.
export async function saveObservedCloudState(writer: ConditionalCloudWriter, observed: string | null) {
  const committed = observed === null ? await writer.insert() : await writer.update(observed)
  if (!committed) throw new CloudWriteConflictError()
}
