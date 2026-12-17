## Add new pipes to Tinybird

So you added a new pipe to Tinybird and want to push that to the server.

```sh
tb push lib/tinybird/endpoints/<PIPENAME>.pipe
```

## Buyer engagement

Deploy the reading data source before the query endpoint.

```sh
tb push lib/tinybird/datasources/buyer_reading_events.datasource
tb push lib/tinybird/endpoints/get_buyer_reading_pages.pipe
```

The application's `TINYBIRD_TOKEN` needs permission to append to `buyer_reading_events__v1` and read `get_buyer_reading_pages__v1`. Reading samples contain resource and visit IDs, version, page, and timing. The data source expires those samples after 90 days.

## Danger Zone

### Delete a data from datasource

```sh
tb datasource delete page_views__v3 --dry-run --sql-condition "viewId='VIEWID' and CAST(pageNumber AS UInt8) = PAGENUMBER" --wait
```
