# Northern - Update 11

Focus: Move the actual DB file `abcd.db` outside of the git

## Consideration details
* `abcd.db` is ment to be an example and starter DB. For that reason the initial DB should be still kept in git as is
* The server boot needs to change to lookup for DB one folder up from the current location. This would make it just out of the scope of the git repo
  * On startup check first if the `abcd.db` exists in the target folder (defined with DB path)
    * If not exists: copy the initial `abcd.db` file to the target folder and mount the DB
    * If exixts: just mount the DB and continue

## Current setup
* Server starting from `northern/src/h2t/Cluster.js`
  * Starting folder: northern
  * Starting command: node src/h2t/Cluster.js
* DB path is `../../../abcd.db`

## New DB path
`../../../../abcd.db`
