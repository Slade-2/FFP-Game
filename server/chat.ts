export const CHAT_LENGTH = 80;
export const CHAT_HISTORY = 60;

export interface ChatMessage {
  id: number;
  seat: number;
  nickname: string;
  text: string;
  time: number;
  spectator?: boolean;
}

export class RoomChat {
  readonly messages: ChatMessage[] = [];
  private sequence = 0;
  private readonly sent = new Map<string, number[]>();

  send(sender: { seat: number; nickname: string; token: string }, input: unknown, time: number): ChatMessage {
    if (typeof input !== 'string' || !input.trim()) throw new Error('请输入消息');
    if (Array.from(input).length > CHAT_LENGTH) throw new Error(`消息最多 ${CHAT_LENGTH} 个字符`);

    // 以房间内的玩家凭证限速。刷新页面或切换连接也不会重置时间窗。
    const cutoff = time - 5000;
    for (const [key, times] of this.sent) {
      if (times[times.length - 1] <= cutoff) this.sent.delete(key);
    }
    const recent = (this.sent.get(sender.token) ?? []).filter(t => t > cutoff);
    if (recent.length >= 4) throw new Error('发送太快，请稍后再试');
    this.sent.set(sender.token, [...recent, time]);

    const message = {
      id: ++this.sequence, seat: sender.seat, nickname: sender.nickname, text: input.trim(), time,
      ...(sender.seat < 0 ? { spectator: true } : {}),
    };
    this.messages.push(message);
    if (this.messages.length > CHAT_HISTORY) this.messages.shift();
    return message;
  }
}
