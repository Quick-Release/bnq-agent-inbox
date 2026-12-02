export default {
  async email(message, env) {
    const started = Date.now();
    const { success } = await env.RL.limit({ key: "probe" });
    console.log(JSON.stringify({ event: "rl", success, subject: message.headers.get("subject"), ms: Date.now() - started }));
    if (!success) throw new Error("rate limited (spike 0004)");
  },
};
