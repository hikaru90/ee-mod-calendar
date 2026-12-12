// SvelteKit's error body as the core declares it (src/app.d.ts App.Error): a module page's
// `error(status, { message, agent })` sends the agent half of the error report (eigen-sdk/official
// pageErrorReport → PageAgentReport). The core checks at compile time that its App.Error accepts this
// shape (_SdkConformanceAppError in src/lib/module-host/official-sdk.ts).
declare global {
  namespace App {
    interface Error {
      agent?: import('eigen-sdk/official').PageAgentReport
    }
  }
}
export {}
