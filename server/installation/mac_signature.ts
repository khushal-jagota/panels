/** The rule of macOS for a program that has this identifier and that our team signed for other Macs. */
export const signed_by_our_team = (identifier: string) =>
  `=identifier "${identifier}" and anchor apple generic` +
  ' and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
  ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
  ' and certificate leaf[subject.OU] = "FB99BBDJBA"';
