# Update 4 - PWA Fabric

This is a fork from first version of PWA Fabric. Focus of this fork will be:

* Rebrend it as PWA Insta
* Add a couple of new features

## New features

* Add new option to save image as HTML POST to `https://pub.eastblue.stream/insta/<timestamp>?isPublic=true`
  * image is already prepared as ASCII encoded string and post should go fine
  * `timestamp` is in nanos
  * in order to do HTTP POST prerequisite is to be signed in into Northern
    * verify if user is signed in and if not redirect to `/fs/get/reg/Reg.html`
* Add option to load last saved image post to `https://pub.eastblue.stream/insta/<timestamp>`
  * to find out posts do the GET on `https://pub.eastblue.stream/insta/?search=%` - this will return JSON string with array of entries
* Add option to load random posted image
  * use the same search to get posts
  * first try to find random among the last 24h period. If none then try among the last month entries

