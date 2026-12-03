from cde_harvester.core.errors import (
    DEPTH_AND_ALTITUDE,
    FILE_LISTING,
    INGEST_FLAG_FALSE,
    MISSING_REQUIRED_VARS,
    NO_SUPPORTED_VARIABLES,
)
from cde_harvester.core.harvest_warnings import NON_CF_STANDARD_NAMES
from cde_harvester.dataset_types.tabledap_features import _axis_bounds_from_metadata
from cde_harvester.utils import (
    eov_standard_name,
    intersection,
    is_cf_standard_name,
    supported_standard_names,
)

# The fixed columns of an EDDTableFromFileNames dataset, which lists files
# rather than serving their data (often declared Grid or Other).
FILE_LISTING_VARIABLES = {"url", "name", "lastModified", "size"}


class CDEComplianceChecker:
    def __init__(self, dataset):
        self.dataset = dataset
        self.logger = dataset.logger
        self.failure_reason_code = ""
        self.failure_details = None

    def failed_error(self, msg, failure_reason_code):
        self.logger.error("Skipping dataset:" + msg)
        self.failure_reason_code = failure_reason_code
        self.failure_details = msg

    def check_required_variables(self):
        # Depth/altitude defaults to 0 when absent.
        # https://coastwatch.pfeg.noaa.gov/erddap/download/setupDatasetsXml.html#LLAT
        if not self.dataset.variables_list:
            self.failed_error(
                "The dataset's ERDDAP info page lists no variables (empty or "
                "unreadable), so its time/latitude/longitude can't be checked",
                MISSING_REQUIRED_VARS,
            )
            return False
        if self.dataset.cdm_data_type == "Grid":
            return self._check_grid_extent()

        required_variables = ["time", "latitude", "longitude"]
        missing_required_vars = [
            x for x in required_variables if x not in self.dataset.variables_list
        ]
        if missing_required_vars:
            self.failed_error(
                f"No variable with destinationName {', '.join(missing_required_vars)}: "
                f"CDE needs {', '.join(required_variables)} to place the dataset "
                "on the map and in time. Rename the matching variable in "
                "datasets.xml (ERDDAP's LLAT convention) if it exists under "
                "another name",
                MISSING_REQUIRED_VARS,
            )
            return False
        return True

    def _check_grid_extent(self):
        # Static grids (no time axis) are valid metadata-only datasets.
        # Curvilinear grids index by gridY/gridX and can't serve their 2-D
        # lat/lon beside the data, so ACDD bounds stand in for an axis range.
        missing = [
            axis
            for axis in ("latitude", "longitude")
            if _axis_bounds_from_metadata(self.dataset, axis) is None
        ]
        if missing:
            self.failed_error(
                f"No {' or '.join(missing)} extent: the grid has no "
                f"{'/'.join(missing)} axis with an actual_range. Add the ACDD "
                "global attributes geospatial_lat_min, geospatial_lat_max, "
                "geospatial_lon_min and geospatial_lon_max (e.g. for a "
                "curvilinear grid whose 2-D latitude/longitude are published "
                "in a separate dataset)",
                MISSING_REQUIRED_VARS,
            )
            return False
        return True

    def check_supported_cf_name(self):
        standard_names_in_dataset = (
            self.dataset.df_variables.query("standard_name != ''")["standard_name"]
            .unique()
            .tolist()
        )

        # ioos_qc flag variables carry "<variable>_<test>_test" names by design.
        non_standard_names = [
            x for x in standard_names_in_dataset
            if not is_cf_standard_name(x) and not x.endswith("_test")
        ]
        if non_standard_names:
            self.dataset.warnings.add(
                NON_CF_STANDARD_NAMES,
                f"{len(non_standard_names)} standard_name(s) not in the CF "
                "standard name table",
                items=non_standard_names,
                count=len(non_standard_names),
            )

        supported_variables = intersection(
            supported_standard_names,
            [eov_standard_name(x) for x in standard_names_in_dataset],
        )
        if not supported_variables:
            self.failed_error("No supported variables found", NO_SUPPORTED_VARIABLES)
            return False
        return True

    def cde_ingest_flag(self):
        """ERDDAP admins opt a dataset out of CDE with the global cde_ingest=False."""
        cde_ingest = self.dataset.globals.get("cde_ingest", "")

        if cde_ingest.lower() == "false":
            self.failed_error(
                "Excluded on purpose: the dataset sets the global attribute "
                f"cde_ingest={cde_ingest}, so CDE does not harvest it. Remove "
                "the attribute (or set it to True) in datasets.xml to include it",
                INGEST_FLAG_FALSE,
            )
            return False
        return True

    def check_not_file_listing(self):
        if FILE_LISTING_VARIABLES.issubset(self.dataset.variables_list or ()):
            self.logger.info("Skipping dataset: ERDDAP file listing")
            self.failure_reason_code = FILE_LISTING
            self.failure_details = (
                "ERDDAP file listing (url, name, lastModified, size): it lists "
                "files rather than serving their data, so there is nothing to map"
            )
            return False
        return True

    def check_only_one_depth(self):
        if (
            "depth" in self.dataset.variables_list
            and "altitude" in self.dataset.variables_list
        ):
            self.failed_error("Found both depth and altitude", DEPTH_AND_ALTITUDE)
            return False
        return True

    def passes_all_checks(self):
        return (
            self.cde_ingest_flag()
            and self.check_not_file_listing()
            and self.check_required_variables()
            and self.check_supported_cf_name()
            and self.check_only_one_depth()
        )
