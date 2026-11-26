async function main() {
  console.log(
    'codesphere-user production bootstrap has no cross-service seeds. ' +
      'Run billing/admin bootstrap in their owning repositories.',
  );
}

main().catch((err) => {
  console.error('Production bootstrap failed:', err);
  process.exit(1);
});
