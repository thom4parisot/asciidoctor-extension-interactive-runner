export const DIRECTORY = '/home/example';

/** What `path` and `util` read from it. Examples do not have access to it. */
export const process = {
  cwd: () => DIRECTORY,
  env: {},
};
