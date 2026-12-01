import { loadEnv } from "vite";
import { createDeparturesHandler } from "./paris-9-passages.mjs";
export { parseVisits } from "./paris-9-passages.mjs";

export function cadetDepartures(server) {
  const env = loadEnv(
    server.config.mode,
    server.config.envDir || process.cwd(),
    "IDFM_",
  );
  const key = process.env.IDFM_PRIM_API_KEY || env.IDFM_PRIM_API_KEY;
  server.middlewares.use("/api/cadet/passages", createDeparturesHandler(key));
}
