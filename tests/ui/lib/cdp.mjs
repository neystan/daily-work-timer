/** 仅连接由本次运行创建的浏览器，统一管理有超时的 CDP 请求。 */
export class CdpConnection {
  // 保存连接和取消信号；连接断开时立刻结束所有未完成请求。
  constructor(socket, { signal, timeoutMs = 12_000, onEvent = () => {}, onFailure = () => {} } = {}) {
    this.socket = socket;
    this.signal = signal;
    this.timeoutMs = timeoutMs;
    this.nextId = 0;
    this.pending = new Map();
    this.terminalError = null;
    this.closing = false;
    this.onFailure = onFailure;
    this.onMessage = (event) => {
      try {
        const message = JSON.parse(String(event.data));
        if (!message.id) { onEvent(message); return; }
        const request = this.pending.get(message.id);
        if (!request) return;
        clearTimeout(request.timer);
        this.pending.delete(message.id);
        if (message.error) request.reject(new Error(message.error.message));
        else request.resolve(message.result);
      } catch (error) { this.fail(new Error('浏览器返回了无效的 CDP 消息。', { cause: error })); }
    };
    // 将关闭、错误和取消传给等待者，避免只靠最长超时退出。
    this.onClose = () => this.fail(new Error('测试浏览器连接已关闭。'));
    this.onError = () => this.fail(new Error('测试浏览器通信失败。'));
    this.onAbort = () => this.rejectAll(signal.reason ?? new Error('界面检查已取消。'));
    socket.addEventListener('message', this.onMessage);
    socket.addEventListener('close', this.onClose);
    socket.addEventListener('error', this.onError);
    signal?.addEventListener('abort', this.onAbort, { once: true });
  }

  // 请求只发给自己的连接；取消后只允许有界的浏览器关闭请求。
  command(method, params = {}, sessionId, { timeoutMs = this.timeoutMs, cleanup = false } = {}) {
    if (this.signal?.aborted && !cleanup) return Promise.reject(this.signal.reason);
    if (this.terminalError && !cleanup) return Promise.reject(this.terminalError);
    if (this.socket.readyState !== 1) return Promise.reject(new Error('测试浏览器连接尚未打开或已经关闭。'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      // 超时后删除请求，后续迟到消息不能重新改变结果。
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 请求超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  // 清空所有等待者；每个请求只会完成或失败一次。
  rejectAll(error) {
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear();
  }

  // 即使故障发生时没有请求，也保留失败并阻止后续操作假通过。
  fail(error) {
    this.rejectAll(error);
    if (this.closing || this.terminalError) return;
    this.terminalError = error;
    this.onFailure(error);
  }

  // 主动关闭阶段允许连接先结束，不能把预期关闭误报为测试故障。
  beginCleanup() { this.closing = true; }

  // 释放监听与请求，不保留跨运行的浏览器连接。
  dispose() {
    this.beginCleanup();
    this.rejectAll(new Error('测试浏览器连接已释放。'));
    this.socket.removeEventListener('message', this.onMessage);
    this.socket.removeEventListener('close', this.onClose);
    this.socket.removeEventListener('error', this.onError);
    this.signal?.removeEventListener('abort', this.onAbort);
    this.socket.close();
  }
}
