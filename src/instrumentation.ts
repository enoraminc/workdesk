/** Next.js runs this once when the server starts. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startOrExit } = await import("./server/startup");
    await startOrExit();
  }
}
