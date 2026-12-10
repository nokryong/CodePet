// Undo refers only to the IDs and revisions saved by the scheduled run. A user
// edit or deletion on either PC invalidates the operation after the sync lease.
function undoMemoryOperation(store, projectId, operation) {
  const state = store.load(projectId);
  if (!store.writable(state)) return false;
  const [after] = operation.after;
  const current = store.find(state.data, after.id);
  if (current?.status !== "active" || current.rev !== after.rev) return false;

  if (operation.action === "archive" || operation.action === "restore") {
    return store.setArchived(projectId, current.id, operation.action === "restore", { baseRev: after.rev }).ok;
  }
  if (operation.action === "merge" || operation.action === "correct") {
    const parents = current.mergedFrom || [];
    if (parents.length !== operation.before.length || !operation.before.every(({ id, rev }) => {
      const parent = store.find(state.data, id);
      return parents.includes(id) && parent?.rev === rev && parent.status === "superseded" && parent.supersededBy === current.id;
    })) return false;
  } else if (operation.action !== "promote" || operation.before.length) return false;

  // Removing the merge edge restores the original records during materialization.
  // A deletion would tombstone the entire chain and prohibit the originals from returning.
  const { mergedFrom, ...previous } = current;
  store.append(state.key, state, [{ ...previous, status: "superseded", rev: current.rev + 1, updatedAt: store.now() }]);
  return true;
}

module.exports = { undoMemoryOperation };
