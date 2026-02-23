// worker-cc.ts
import "dotenv/config";
import { startCustomerCareWorker } from "./src/modules/customerCare/worker/ccWorker";

startCustomerCareWorker();
