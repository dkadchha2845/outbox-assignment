-- Runs once, when the data directory is first initialized.
-- The application database is created by POSTGRES_DB; this adds the one the test suites use,
-- so that tests never touch development data.
CREATE DATABASE reachinbox_test;
