FROM node:22-alpine
WORKDIR /app
COPY api ./api
COPY data ./data
ENV PORT=8787
EXPOSE 8787
CMD ["node", "api/server.js"]
