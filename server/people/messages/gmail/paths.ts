export const profile = '/users/me/profile';
export const history = '/users/me/history';
export const messages = '/users/me/messages';
export const message = (id: string) => messages + '/' + encodeURIComponent(id);

export const download = 'download_attachment';
export const gmail_reads = {
  direct: [profile, history, messages, message('*')],
  tools: [download],
};
