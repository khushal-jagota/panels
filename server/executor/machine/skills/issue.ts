export function skill_issue(name: string, error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code;
  const why =
    code === 'ENOSPC' || code === 'EDQUOT'
      ? 'There is no space left.'
      : code === 'EISDIR' || code === 'ENOTDIR'
        ? 'A folder and a file have the same name.'
        : code === 'ENAMETOOLONG'
          ? 'A file name is too long.'
          : code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
            ? 'This computer refused permission to write a file.'
            : code
              ? 'This computer could not save a file (' + code + ').'
              : 'This computer could not install the files.';
  return name + ' was left out. ' + why;
}
