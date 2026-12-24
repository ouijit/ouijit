const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** "2 chats", "1 chat, 1 terminal", "3 terminals": a group's sessions counted by kind. */
export function sessionCount(surfaces: (string | undefined)[]): string {
  const chats = surfaces.filter((surface) => surface === 'chat').length;
  const terminals = surfaces.length - chats;
  return [chats && plural(chats, 'chat'), terminals && plural(terminals, 'terminal')].filter(Boolean).join(', ');
}
