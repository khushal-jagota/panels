export const profile = '/users/me/profile';
export const history = '/users/me/history';
export const messages = '/users/me/messages';
export const message = (id: string) => messages + '/' + encodeURIComponent(id);
export const attachment = (id: string, file: string) =>
  message(id) + '/attachments/' + encodeURIComponent(file);

export const gmail_reads = [profile, history, messages, message('*'), attachment('*', '*')];
