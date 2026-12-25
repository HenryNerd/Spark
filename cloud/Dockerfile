FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node cloud/server.mjs ./cloud/server.mjs
COPY --chown=node:node cloud/public ./cloud/public
COPY --chown=node:node src/*-state.mjs ./src/
RUN mkdir -p /data && chown node:node /data
ENV SPARK_CLOUD_HOST=0.0.0.0 \
    SPARK_CLOUD_PORT=4183 \
    SPARK_CLOUD_DB_PATH=/data/spark-cloud.sqlite
USER node
VOLUME ["/data"]
EXPOSE 4183
CMD ["node", "cloud/server.mjs"]
