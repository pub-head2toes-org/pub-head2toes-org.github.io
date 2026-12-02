# PWA Zine - Update 1

Focus: Adding the admin functionality for easy configuration of a new `issue`

## Considerations

* Access URL: `https://zine.eastblue.stream/admin`
  * Start with checking the Northern user is signed in. Redirect to Reg.html if not
  * Landing admin page to request for the `issue` to be entered first
  * All data to be saved in Northern DB with following path prefix: `/zine/<issue>`
* In Northern DB following data to be stored for the given `issue`
  * `/zine/<issue>/map.json` - holds image name to be used as map (size 5000 by 5000 pixels)
  * `/zine/<issue>/objects.json` - holds object information as the current JSON file stored in file system
  * `/zine/<issue>/img/<image_name>` - in this path to be all images refered from: `map.json` and `objects.json`
    * Images to be store as base 64 encoded string that encodes image
* Add the page to enter or edit map and objects JSON
  * Add image upload functionality
  * Add object attributes settings like: image name and object type and image position on the map
* Add map and objects preview


