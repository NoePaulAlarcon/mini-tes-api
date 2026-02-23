import "dotenv/config";

import express, { Request, Response } from "express";
import http from "http";
import cors from "cors";

import { PORT } from "./config/env";
import { connectDB } from "./config/db";

import { ApolloServer } from "@apollo/server";
import { ApolloServerPluginDrainHttpServer } from "@apollo/server/plugin/drainHttpServer";
import { expressMiddleware } from "@as-integrations/express5";

import { typeDefs, resolvers } from "./graphql/schema";
import { ccDemoRouter } from "./modules/customerCare";
import { realtimeRouter } from "./routes/realtime";

async function startServer() {
  const db = await connectDB();

  const app = express();
  const httpServer = http.createServer(app);

  (app.locals as any).db = db;

  // ✅ middleware global (aplica a /demo y /realtime también)
  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  app.use(realtimeRouter);

  app.get("/health", (req: Request, res: Response) => {
    res.json({
      status: "ok",
      service: "mini-tes-api",
      timestamp: new Date().toISOString(),
    });
  });

  const apolloServer = new ApolloServer({
    typeDefs,
    resolvers,
    plugins: [ApolloServerPluginDrainHttpServer({ httpServer })],
  });

  await apolloServer.start();

  app.use(
    "/graphql",
    expressMiddleware(apolloServer, {
      context: async ({ req }) => ({
        db: req.app.locals.db,
        req,
      }),
    })
  );

  app.use("/demo", ccDemoRouter);

  await new Promise<void>((resolve) => {
    httpServer.listen({ port: PORT }, resolve);
  });

  console.log(`Mini TES API en http://localhost:${PORT}`);
}

startServer().catch((err) => console.error(err));
