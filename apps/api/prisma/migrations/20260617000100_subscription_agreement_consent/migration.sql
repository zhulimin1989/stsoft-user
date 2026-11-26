-- Track user consent for the domestic subscription / auto-renewal agreement.
ALTER TYPE "AgreementType" ADD VALUE IF NOT EXISTS 'SUBSCRIPTION';
