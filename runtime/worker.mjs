import { serve } from "./protocol.mjs";
import { executeOperation } from "./operations.mjs";

await serve(executeOperation);
