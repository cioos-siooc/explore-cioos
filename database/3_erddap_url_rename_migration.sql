-- Move datasets harvested from a server that changed address to its new URL,
-- keeping their pks, coverage and harvest history instead of re-harvesting
-- them under a new identity and pruning the old one.
--
-- Re-applied on every deploy (db_migrate); a no-op once the rows have moved.
-- The former URL stays an alias in the harvester (ERDDAP_FORMER_URLS) and the
-- frontend (erddapServers.json formerUrls).
DO $$
DECLARE
  old_url constant text := 'https://cioosatlantic.ca/erddap';
  new_url constant text := 'https://erddap.cioosatlantic.ca/erddap';
BEGIN
  UPDATE cde.datasets
     SET erddap_url = new_url,
         wms_url = replace(wms_url, old_url, new_url),
         metadata = replace(metadata::text, old_url, new_url)::jsonb
   WHERE erddap_url = old_url;
  UPDATE cde.datasets_lookup SET erddap_url = new_url WHERE erddap_url = old_url;
  UPDATE cde.profiles SET erddap_url = new_url WHERE erddap_url = old_url;
  UPDATE cde.trajectory_days SET erddap_url = new_url WHERE erddap_url = old_url;
  UPDATE cde.trajectory_points SET erddap_url = new_url WHERE erddap_url = old_url;
  UPDATE cde.skipped_datasets SET erddap_url = new_url WHERE erddap_url = old_url;
  UPDATE cde.harvest_attempts SET erddap_url = new_url WHERE erddap_url = old_url;
  UPDATE cde.harvest_runs SET triggered_source = new_url WHERE triggered_source = old_url;
END $$;
