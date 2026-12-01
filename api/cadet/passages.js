import { createDeparturesHandler } from "../../scripts/paris-9-passages.mjs";

export default createDeparturesHandler(process.env.IDFM_PRIM_API_KEY);
