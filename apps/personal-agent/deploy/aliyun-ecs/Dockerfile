FROM public.ecr.aws/docker/library/node:22.19-bookworm-slim

WORKDIR /workspace

COPY . .

RUN npm ci --ignore-scripts
RUN npm run build

ENV NODE_ENV=production
ENV PORT=4317
ENV AGENT_HOST=0.0.0.0

EXPOSE 4317

CMD ["npm", "run", "start", "--workspace=pi-personal-agent"]
