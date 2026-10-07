import express, { type Express } from 'express';
import type { Config } from '../config/index.js';
import type { Database } from '../db/client.js';
import { createSecretBox } from '../lib/crypto.js';
import type { AppLogger } from '../lib/logger.js';
import { recordAudit } from '../modules/audit/audit.service.js';
import { createAuthService } from '../modules/auth/auth.service.js';
import { createGoogleIdentity, type GoogleIdentity } from '../modules/auth/google-identity.js';
import { createUserRepository } from '../modules/auth/user.repository.js';
import { createCampaignRepository } from '../modules/campaigns/campaign.repository.js';
import { createScheduleService } from '../modules/campaigns/schedule.service.js';
import { createEmailRepository } from '../modules/emails/email.repository.js';
import { createEmailService } from '../modules/emails/email.service.js';
import { createRecipientsService } from '../modules/recipients/recipients.service.js';
import { createEtherealProvisioner } from '../modules/senders/ethereal.provisioner.js';
import type { MailboxProvisioner } from '../modules/senders/mailbox-provisioner.js';
import { createSenderRepository } from '../modules/senders/sender.repository.js';
import { createSenderService } from '../modules/senders/sender.service.js';
import { createSearchClient, type SearchClient } from '../modules/search/client.js';
import { createSearchService } from '../modules/search/search.service.js';
import { createSlackClient, type SlackClient } from '../modules/slack/client.js';
import { createSlackRepository } from '../modules/slack/slack.repository.js';
import { createSlackService } from '../modules/slack/slack.service.js';
import type { EmailEnqueuer } from '../queues/enqueue.js';
import type { QueueSet } from '../queues/queue-set.js';
import type { SearchIndexJobs } from '../queues/search-index.js';
import type { RedisClient } from '../redis/client.js';
import { createAuthController } from './controllers/auth.controller.js';
import { createCampaignsController } from './controllers/campaigns.controller.js';
import { createEmailsController } from './controllers/emails.controller.js';
import { createRecipientsController } from './controllers/recipients.controller.js';
import { createSearchController } from './controllers/search.controller.js';
import { createSendersController } from './controllers/senders.controller.js';
import { createSlackController } from './controllers/slack.controller.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { originCheck } from './middleware/origin-check.js';
import { createRateLimiters } from './middleware/rate-limit.js';
import { requestId } from './middleware/request-id.js';
import { pathOf, requestLogger } from './middleware/request-logger.js';
import { corsPolicy, noStore, securityHeaders } from './middleware/security.js';
import { sessionMiddleware } from './middleware/session.js';
import { singleFileUpload } from './middleware/upload.js';
import { adminRouter } from './routes/admin.js';
import { apiRouter } from './routes/api.js';
import { authRouter } from './routes/auth.js';
import { testLoginRouter } from './routes/test-login.js';
import { healthRouter } from './routes/health.js';

/** Everything the HTTP layer needs from the outside. Tests pass their own. */
export interface AppDependencies {
  config: Config;
  db: Database;
  redis: RedisClient;
  logger: AppLogger;
  /**
   * The Google login client. Left out in normal use, where it is built from the
   * configuration (and is null if no credentials are configured). Tests pass
   * one that talks to a local stand-in for Google.
   */
  google?: GoogleIdentity | null;
  /**
   * Creates the mailbox behind a new sender. Left out in normal use, where it
   * creates Ethereal accounts. Tests pass their own, or null for "switched
   * off", so that no test reaches the network unless it means to.
   */
  mailboxProvisioner?: MailboxProvisioner | null;
  /**
   * The Slack client. Left out in normal use, where it is built from the
   * configuration (and is null if no credentials are configured). Tests pass
   * one that talks to a local stand-in for Slack.
   */
  slack?: SlackClient | null;
  /** Creates the delayed queue jobs for stored emails. */
  emailEnqueuer: EmailEnqueuer;
  /** Adds the jobs that keep the search index up to date. */
  searchIndexJobs: SearchIndexJobs;
  /** Every queue, for the queue dashboard and the readiness report. */
  queues: QueueSet;
  /**
   * The Elasticsearch client that search requests use. Left out in tests that
   * are not about search, where one is built from the configuration; it
   * connects to nothing until a search is made.
   */
  searchClient?: SearchClient;
}

/**
 * Builds the Express application without starting a server, so tests can drive
 * it in-process and `server.ts` decides when and where to listen.
 *
 * The order of middleware below is deliberate and is part of the security
 * design; each step is commented with why it sits where it does.
 */
export function createApp(deps: AppDependencies): Express {
  const { config, logger } = deps;
  const app = express();
  const limiters = createRateLimiters({
    config,
    redis: deps.redis,
    onStoreError: (error) => {
      logger.warn({ event: 'RATE_LIMIT_STORE_ERROR', err: error });
    },
  });

  // Composition: repositories, then the services that use them, then controllers.
  const google =
    deps.google !== undefined
      ? deps.google
      : config.google
        ? createGoogleIdentity(config.google)
        : null;
  const users = createUserRepository(deps.db);

  const secrets = createSecretBox(config.encryptionKey);
  const senderRepository = createSenderRepository(deps.db);
  const senderService = createSenderService({
    config,
    senders: senderRepository,
    secrets,
    provisioner:
      deps.mailboxProvisioner !== undefined ? deps.mailboxProvisioner : createEtherealProvisioner(),
  });
  const auth = createAuthService({
    google,
    users,
    senders: senderService,
    audit: (entry) => recordAudit(deps.db, entry),
    logger,
  });
  const authController = createAuthController({ config, auth, logger });
  const sendersController = createSendersController(senderService);

  const slackClient =
    deps.slack !== undefined
      ? deps.slack
      : config.slack
        ? createSlackClient(config.slack, { apiBaseUrl: config.slack.apiBaseUrl })
        : null;
  const slackService = createSlackService({
    client: slackClient,
    connections: createSlackRepository(deps.db, secrets),
    redis: deps.redis,
    logger,
  });
  const slackController = createSlackController({ config, slack: slackService, logger });

  const searchClient = deps.searchClient ?? createSearchClient(config.elasticsearch);
  const searchController = createSearchController(
    createSearchService({ client: searchClient, alias: config.elasticsearch.index, logger }),
  );

  const emailRepository = createEmailRepository(deps.db);
  const emailsController = createEmailsController(createEmailService(emailRepository));
  const recipientsController = createRecipientsController(createRecipientsService(config));
  const campaignsController = createCampaignsController(
    createScheduleService({
      config,
      senders: senderRepository,
      campaigns: createCampaignRepository(deps.db),
      enqueuer: deps.emailEnqueuer,
      searchIndex: deps.searchIndexJobs,
      logger,
    }),
  );

  app.disable('x-powered-by');
  app.set('trust proxy', config.http.trustProxy);

  // First, so that every response and every log line can carry the request ID.
  app.use(requestId());
  // Headers next, so that every response carries them, errors included.
  app.use(securityHeaders());

  // Probes come from infrastructure, not browsers: no CORS, no limits, no
  // cookies, and no access-log line every few seconds.
  app.use(
    healthRouter({ db: deps.db, redis: deps.redis, search: searchClient, queues: deps.queues }),
  );

  // The queue dashboard, if it has credentials: without them it does not
  // exist, in any environment. Here, before the access log, because the page
  // polls every few seconds; it logs its own failed logins and its own writes.
  // And before the session, the origin check and the API's limits, none of
  // which apply to it: it has its own password, its own origin rule (its page
  // is served from this origin, not the dashboard's), and its own limit.
  if (config.bullBoard) {
    app.use(
      adminRouter({
        queues: deps.queues,
        credentials: config.bullBoard,
        readOnly: config.isProduction,
        limiter: limiters.adminFailures,
        logger,
      }),
    );
  }

  app.use(requestLogger(logger));
  app.use(corsPolicy(config));
  app.use(noStore());

  // Reads the session cookie. Costs nothing for a request without one, and a
  // cookie with a bad signature is discarded without touching Redis.
  app.use(sessionMiddleware(config, deps.redis));

  // Cheap rejections before any expensive work: limits, then the origin of
  // writes, and only then is a request body read and parsed.
  app.use(limiters.general);
  app.use('/auth', limiters.auth);
  app.use(originCheck(config));
  app.use(express.json({ limit: config.http.jsonBodyLimit }));

  app.use(authRouter(authController));
  if (config.e2eAuthBypassSecret) {
    app.use(testLoginRouter({ secret: config.e2eAuthBypassSecret, users }));
  }
  app.use(
    '/api',
    apiRouter({
      users,
      authController,
      sendersController,
      emailsController,
      recipientsController,
      campaignsController,
      searchController,
      slackController,
      upload: singleFileUpload(config),
      scheduleLimiter: limiters.schedule,
    }),
  );

  // The 404 comes after every router, the error handler after everything.
  app.use(notFoundHandler());
  app.use(
    errorHandler({
      reportUnexpected: (error, { req, failure }) => {
        logger.error({
          event: 'UNEXPECTED_ERROR',
          err: error,
          method: req.method,
          path: pathOf(req),
          status: failure.status,
        });
      },
    }),
  );

  return app;
}
