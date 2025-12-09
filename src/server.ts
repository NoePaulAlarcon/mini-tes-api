import express, { Request, Response } from 'express';
import http from 'http';
import cors from 'cors';

import { PORT } from './config/env';
import { connectDB } from './config/db';

import { ApolloServer } from '@apollo/server';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
// ⬇️ NUEVO import: integración para Express 5
import { expressMiddleware } from '@as-integrations/express5';

import { typeDefs, resolvers } from './graphql/schema';


async function startServer() {
  // 1) Conectar a la base de datos
  await connectDB();

  // 2) Crear app de Express y servidor HTTP
  const app = express();
  const httpServer = http.createServer(app);

  // 3) Middleware global para JSON
  app.use(express.json());

  // 4) Endpoint de salud
  app.get('/health', (req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'mini-tes-api',
      timestamp: new Date().toISOString()
    });
  });

  // 5) Instanciar Apollo Server
  const apolloServer = new ApolloServer({
    typeDefs,
    resolvers,
    plugins: [ApolloServerPluginDrainHttpServer({ httpServer })],
  });

  // 6) Arrancar Apollo
  await apolloServer.start();

  // 7) Montar middleware de GraphQL en /graphql
  app.use(
    '/graphql',
    cors(),
    express.json(), // parser de JSON para esa ruta
    expressMiddleware(apolloServer, {
      context: async ({ req }) => {
        // Aquí luego meteremos usuario, auth, etc.
        return {};
      },
    }),
  );

  // 8) Levantar servidor HTTP
  await new Promise<void>((resolve) =>
    httpServer.listen({ port: PORT }, resolve),
  );

  console.log(`Mini TES API escuchando en http://localhost:${PORT}`);
  console.log(`GraphQL disponible en http://localhost:${PORT}/graphql`);
}

// Ejecutar arranque
startServer().catch((err) => {
  console.error('Error al iniciar el servidor:', err);
});

