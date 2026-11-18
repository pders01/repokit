import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withGitBudget } from "@jpahd/repository-core/git";
import { AnnotationService } from "@jpahd/source-annotations";
import { commitFile, fixture } from "./helpers.mjs";

// Preserve the publication races from server/annotations/service.test.ts.
const input = { ref: "HEAD", path: "src.ts", startLine: 1, endLine: 1 };
const author = { kind: "human", name: "A" };

test("readers retry an active first-save initialization without accepting a partial store", async (t) => {
  const { root, base } = await fixture(t);
  await commitFile(root, "src.ts", "const value = 1;\nreturn value;\n");
  const service = new AnnotationService(base);
  let saveStarted;
  const started = new Promise((resolve) => { saveStarted = resolve; });
  let continueSave;
  const gate = new Promise((resolve) => { continueSave = resolve; });
  let paused = false;
  // Hold the first publication; the real compiled save performs the write.
  const originalSave = service.save.bind(service);
  service.save = async (...args) => {
    if (!paused) {
      paused = true;
      saveStarted();
      await gate;
    }
    return originalSave(...args);
  };

  const reader = new AnnotationService(base);
  const sawLock = Promise.withResolvers();
  const checkLock = reader.initializationLockActive.bind(reader);
  reader.initializationLockActive = async (...args) => {
    const active = await checkLock(...args);
    sawLock.resolve(active);
    return active;
  };
  const writing = service.create(root, { ...input, body: "first" }, author);
  let reading;
  try {
    // Surface a failed create instead of waiting indefinitely for its save.
    await Promise.race([started, writing.then(() => assert.fail("first save was not paused"))]);
    reading = reader.export(root);
    assert.equal(await Promise.race([sawLock.promise, reading.then(() => assert.fail("reader bypassed first write"))]), true);
  } finally {
    continueSave();
  }
  const [created, snapshot] = await Promise.all([writing, reading]);
  assert.equal(snapshot.repository.id, created.repositoryId);
  assert.deepEqual(snapshot.annotations, [created]);
  assert.deepEqual((await new AnnotationService(base).export(root)).annotations, [created]);
});

test("readers reload after a first writer publishes and releases its lock during handoff", async (t) => {
  const { root, base } = await fixture(t);
  await commitFile(root, "src.ts", "const value = 1;\n");
  const writer = new AnnotationService(base);
  const reader = new AnnotationService(base);
  const { promise: start, resolve: begin } = Promise.withResolvers();
  const writing = start.then(() => writer.create(root, { ...input, body: "first" }, author));
  const load = reader.load.bind(reader);
  let first = true;
  reader.load = async (...args) => {
    const loaded = await load(...args);
    if (first) {
      first = false;
      assert.equal(loaded, undefined);
      begin();
      await writing; // The first lookup missed; the writer is now already unlocked.
    }
    return loaded;
  };
  const snapshot = await reader.export(root);
  const created = await writing;
  assert.equal(snapshot.repository.id, created.repositoryId);
  assert.deepEqual(snapshot.annotations, [created]);
});

test("create and import leave the Git budget before publication", async (t) => {
  const { root, base, directory } = await fixture(t);
  await commitFile(root, "src.ts", "const value = 1;\n");
  const source = new AnnotationService(base);
  const destination = new AnnotationService(join(directory, "incoming"));
  let saves = 0;
  for (const service of [source, destination]) {
    const save = service.save.bind(service);
    service.save = async (...args) => {
      // A fresh budget would be refused if publication still inherited the
      // preflight budget. No Git work is needed for this probe.
      await withGitBudget(async () => {});
      saves++;
      return save(...args);
    };
  }
  await source.create(root, { ...input, body: "budgeted" }, author);
  assert.deepEqual(await destination.import(root, await source.export(root)), { imported: 1, skipped: 0 });
  assert.equal(saves, 2);
});

test("a pre-publication failure leaves no note, and a later create publishes exactly one", async (t) => {
  const { root, base } = await fixture(t);
  await commitFile(root, "src.ts", "const value = 1;\n");
  const service = new AnnotationService(base);
  service.save = async () => { throw new Error("fixture save refused before publication"); };
  await assert.rejects(service.create(root, { ...input, body: "note" }, author), /fixture save refused/);
  const reader = new AnnotationService(base);
  assert.deepEqual((await reader.export(root)).annotations, []);
  const created = await reader.create(root, { ...input, body: "note" }, author);
  assert.deepEqual((await reader.export(root)).annotations, [created]);
});

test("a lock cleanup failure after publication reports committed data, not a retryable mutation", async (t) => {
  const { root, base } = await fixture(t);
  await commitFile(root, "src.ts", "const value = 1;\n");
  const service = new AnnotationService(base);
  const save = service.save.bind(service);
  service.save = async (context, ...args) => {
    await save(context, ...args);
    await writeFile(join(context.lockPath, "fixture"), "keep lock nonempty", { mode: 0o600 });
  };
  await assert.rejects(service.create(root, { ...input, body: "published" }, author), (error) => {
    assert.match(error.message, /lock cleanup failed.*published.*do not retry the mutation/i);
    assert.ok(["ENOTEMPTY", "EEXIST"].includes(error.cause?.code));
    return true;
  });
  const snapshot = await new AnnotationService(base).export(root);
  assert.deepEqual(snapshot.annotations.map((annotation) => annotation.body), ["published"]);
  await assert.rejects(service.delete(root, snapshot.annotations[0].id, 1), /stale locks require manual recovery/);
});

test("keeps concurrent readers on complete snapshots", async (t) => {
  const { root, base } = await fixture(t);
  await commitFile(root, "src.ts", "const value = 1;\nreturn value;\n");
  const service = new AnnotationService(base);
  const annotation = await service.create(root, { ...input, body: "before" }, author);
  const reads = Promise.all(Array.from({ length: 8 }, () => service.list(root, { ref: "HEAD" })));
  const updated = service.update(root, { id: annotation.id, expectedRevision: 1, body: "after" });
  const [snapshots, result] = await Promise.all([reads, updated]);
  assert.equal(result.revision, 2);
  assert.equal(result.body, "after");
  for (const snapshot of snapshots) {
    assert.equal(snapshot.items.length, 1);
    assert.equal(snapshot.repositoryId, annotation.repositoryId);
    const observed = snapshot.items[0].annotation;
    // Neither a missing record nor a mixed revision/body is a complete snapshot.
    assert.deepEqual(observed, observed.revision === 1 ? annotation : result);
  }
  assert.deepEqual((await new AnnotationService(base).export(root)).annotations, [result]);
});
