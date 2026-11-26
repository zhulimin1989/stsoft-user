# 企业审核轴与开通轴正交

阿里云企业二要素通过只把 Realname Verification 标为 `VERIFIED`，不自动开通企业账户。须经 Enterprise Onboarding Application（付款 → 人工审核）批准后才 `startProvisioning`。把「核验通过」与「账户可用」拆开，是为了让付费与运营审核发生在开通之前，并避免把 KYC 结果当成已可计费的企业主体。
