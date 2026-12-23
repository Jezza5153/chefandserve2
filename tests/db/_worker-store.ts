/** Invented file storage behind the workers, two files on a page. Import this first. */
import { stubModule } from "../_support/preload";

const invented = { R2_ACCESS_KEY_ID: "test-key", R2_SECRET_ACCESS_KEY: "test-secret", R2_BUCKET: "test-bucket", R2_ENDPOINT: "https://storage.test.invalid" };

export const store = {
  /** Address of the file, and when it was written. */
  files: new Map<string, Date>(),
  /** Files that will not go. */
  stuck: new Set<string>(),
  /** Nothing answers. */
  down: false,
  /** Files go, but nobody may see which ones there are. */
  closed: false,
  /** What was thrown away, in that order. */
  thrown: [] as string[],
  /** Called before a file goes. */
  before: undefined as undefined | (() => Promise<unknown>),
  /** The worker has, or has not, the keys of the storage. */
  connect(on: boolean) {
    for (const [name, value] of Object.entries(invented)) {
      if (on) process.env[name] = value;
      else delete process.env[name];
    }
  },
  reset() {
    store.files.clear();
    store.stuck.clear();
    store.thrown = [];
    store.down = false;
    store.closed = false;
    store.before = undefined;
    store.connect(true);
  },
};

type Input = { Key: string; Prefix: string; ContinuationToken?: string };
class Command {
  constructor(readonly input: Input) {}
}
class List extends Command {
  readonly does = "list";
}
class Delete extends Command {
  readonly does = "delete";
}

stubModule("@aws-sdk/client-s3", {
  ListObjectsV2Command: List,
  DeleteObjectCommand: Delete,
  GetObjectCommand: Command,
  PutObjectCommand: Command,
  S3Client: class {
    async send(command: Command) {
      if (store.down) throw new Error("storage is away");
      const { Key, Prefix, ContinuationToken } = command.input;
      if (command instanceof List) {
        if (store.closed) throw new Error("no right to look");
        const from = Number(ContinuationToken ?? 0);
        const all = [...store.files].filter(([key]) => key.startsWith(Prefix));
        return {
          Contents: all.slice(from, from + 2).map(([key, at]) => ({ Key: key, LastModified: at })),
          NextContinuationToken: all.length > from + 2 ? String(from + 2) : undefined,
        };
      }
      if (!(command instanceof Delete)) throw new Error("the clean-up only looks and deletes");
      await store.before?.();
      if (store.stuck.has(Key)) throw new Error("this file will not go");
      store.files.delete(Key);
      store.thrown.push(Key);
      return {};
    }
  },
});
