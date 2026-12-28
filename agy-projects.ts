import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  bytesToUtf8,
  decodeProtoFields,
  defaultRealpath,
  encodeProtoLengthDelimited,
  fileUriToPath,
  isEnoent,
  normalizePathKey,
  updateTrajectoryMetadata,
  type ProtoField,
  type SqliteDatabaseClass,
} from "./agy-fork.ts";
import { readBoundedRegularFile } from "./runtime-primitives.ts";

export const BB_ANTIGRAVITY_PROJECT_DIR_ENV = "BB_ANTIGRAVITY_PROJECT_DIR";
export const BB_ANTIGRAVITY_PROJECT_LOOKUP_FAILED_ENV = "BB_ANTIGRAVITY_PROJECT_LOOKUP_FAILED";

export interface AgyProjects {
  /** Returns the thread's project, or `undefined` for the default one. Throws when it is unknown. */
  find(): string | undefined;
  /** Stores the project in a conversation that no `agy` process holds. Returns `false` when it does not exist. */
  assign(sessionId: string, projectId: string | undefined): boolean;
}

export function createAgyProjects({ geminiDir, appDataDir, Database, log, env = process.env }: {
  geminiDir: string;
  appDataDir: string;
  Database: SqliteDatabaseClass;
  log?: (message: string) => void;
  env?: NodeJS.ProcessEnv;
}): AgyProjects {
  const directory = env[BB_ANTIGRAVITY_PROJECT_DIR_ENV];
  const lookupFailed = Boolean(env[BB_ANTIGRAVITY_PROJECT_LOOKUP_FAILED_ENV]);
  return {
    find() {
      if (lookupFailed) throw new Error("BB could not look up the folder of this thread's project, so its Antigravity permission rules are unknown. Send the message again.");
      return directory ? findAgyProject(geminiDir, directory, log) : undefined;
    },
    assign: (sessionId, projectId) => assignAgyConversationProject(appDataDir, sessionId, projectId, Database),
  };
}

const TRAJECTORY_PROJECT_FIELD = 18;
const DEFAULT_PROJECT_ID = "default-cli-project";

function rewriteTrajectoryMetadataProject(blob: Uint8Array, projectId: string): Uint8Array | null {
  const fields = decodeProtoFields(blob);
  if (fields === null || fields.length === 0) throw new Error("the conversation metadata is malformed");
  const isProject = (field: ProtoField) => field.fieldNumber === TRAJECTORY_PROJECT_FIELD && field.wireType === 2;
  const current = fields.filter(isProject).map(field => bytesToUtf8(field.value));
  if (current.length === 1 && current[0] === projectId) return null;
  return Buffer.concat([
    ...fields.filter(field => !isProject(field)).map(field => field.raw),
    encodeProtoLengthDelimited(TRAJECTORY_PROJECT_FIELD, Buffer.from(projectId, "utf8")),
  ]);
}

/**
 * Stores `projectId`, or agy's default project, in a conversation. `agy` applies no project rules to
 * a loaded conversation without a stored project or with the id of a deleted one. An `agy` process
 * that already holds the conversation keeps the previous project until the session is closed and resumed.
 * Returns `false` when the conversation does not exist, and throws when the project cannot be stored.
 */
export function assignAgyConversationProject(
  appDataDir: string,
  sessionId: string,
  projectId: string | undefined,
  Database: SqliteDatabaseClass,
): boolean {
  const result = updateTrajectoryMetadata(appDataDir, sessionId, Database, blob => rewriteTrajectoryMetadataProject(blob, projectId ?? DEFAULT_PROJECT_ID));
  if (result === "empty") throw new Error("the conversation has no saved metadata");
  return result !== "missing";
}

const MAX_PROJECT_BYTES = 1024 * 1024;

function canonicalPath(path: string): string {
  return normalizePathKey(defaultRealpath(path) ?? path, process.platform);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function projectFolders(project: unknown): string[] {
  const projectResources = asRecord(asRecord(project)?.projectResources);
  const resources = projectResources?.resources;
  if (!Array.isArray(resources)) return [];
  const folders: string[] = [];
  for (const item of resources) {
    const resource = asRecord(item);
    const gitFolder = asRecord(resource?.gitFolder);
    const uri = typeof resource?.folderUri === "string"
      ? resource.folderUri
      : typeof gitFolder?.folderUri === "string"
        ? gitFolder.folderUri
        : null;
    if (!uri) continue;
    const path = fileUriToPath(uri, process.platform);
    if (path !== null) folders.push(path);
  }
  return folders;
}

/**
 * Returns the id of an existing Antigravity project under `<geminiDir>/config/projects/` that lists
 * `directory` as one of its folders, or `undefined` if none matches. Strictly read-only: never
 * creates or edits project files, so users who only use `default-cli-project` keep their existing
 * default rules and pay no session reopen round trip.
 */
export function findAgyProject(
  geminiDir: string,
  directory: string,
  log: (message: string) => void = () => {},
): string | undefined {
  const projectsDir = join(geminiDir, "config", "projects");
  const target = canonicalPath(directory);
  let names: string[] = [];
  try {
    names = readdirSync(projectsDir).filter(name => name.endsWith(".json")).sort();
  } catch (error) {
    if (isEnoent(error)) return undefined;
    const message = `could not list Antigravity projects in ${projectsDir}: ${error instanceof Error ? error.message : String(error)}`;
    log(message);
    throw new Error(message);
  }
  let readFailure: Error | undefined;
  for (const name of names) {
    const filePath = join(projectsDir, name);
    try {
      const read = readBoundedRegularFile(filePath, MAX_PROJECT_BYTES, { followSymlinks: true });
      if (!read.ok) {
        if (read.reason === "missing") continue;
        throw new Error(read.reason);
      }
      const project: unknown = JSON.parse(read.content);
      const id = asRecord(project)?.id;
      if (typeof id !== "string" || id.length === 0) continue;
      if (projectFolders(project).some(folder => canonicalPath(folder) === target)) return id;
    } catch (error) {
      const message = `could not read Antigravity project ${filePath}: ${error instanceof Error ? error.message : String(error)}`;
      log(message);
      readFailure ??= new Error(message);
    }
  }
  if (readFailure !== undefined) throw readFailure;
  return undefined;
}
