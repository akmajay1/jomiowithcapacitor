
import React, { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import Header from "@/components/Header";
import { useLocationStore } from "@/stores/locationStore";
import { useAuthStore } from "@/stores/authStore";
import { supabase } from "@/lib/supabase";
import { Navigation, MapPin, AlertCircle, Search } from "lucide-react";

const DeliveryLocationPage = () => {
  const navigate = useNavigate();
  const setDeliveryLocation = useLocationStore((state) => state.setDeliveryLocation);
  const { user } = useAuthStore();
  const [selected, setSelected] = useState<{ lat: number; lng: number; address: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [addressNickname, setAddressNickname] = useState("");
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [hasLocationPermission, setHasLocationPermission] = useState<boolean | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [mapLoaded, setMapLoaded] = useState(false);
  const [mapInstance, setMapInstance] = useState<any>(null);
  const mapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if ('geolocation' in navigator) {
      navigator.permissions.query({ name: 'geolocation' }).then((result) => {
        setHasLocationPermission(result.state === 'granted');
      }).catch(() => {
        setHasLocationPermission(false);
      });
    } else {
      setHasLocationPermission(false);
    }
  }, []);

  // Define a global callback for Google Maps API
  window.initMapCallback = () => {
    console.log('Google Maps API global callback (initMapCallback) executed.');
    // Dispatch a custom event to notify React component that API is ready
    window.dispatchEvent(new Event('googleMapsApiLoaded'));
  };

  useEffect(() => {
    const initMap = (mapElement: HTMLDivElement) => {
      console.log('initMap called with mapElement:', mapElement);
      if (!window.google?.maps) {
        console.log('Google Maps API not ready. Retrying...');
        return;
      }

      if (mapInstance) {
        console.log('Map already initialized. Skipping re-initialization.');
        setMapLoaded(true);
        return;
      }

      try {
        console.log('Attempting to initialize new Google Map instance...');
        const map = new window.google.maps.Map(mapElement, {
          center: { lat: 25.9716, lng: 85.5946 },
          zoom: 16,
          gestureHandling: 'greedy',
          zoomControl: true,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
          disableDefaultUI: true,
        });
        console.log('Google Map instance created.');

        setMapInstance(map);

        let debounceTimeout: NodeJS.Timeout;
        map.addListener('idle', () => {
          clearTimeout(debounceTimeout);
          debounceTimeout = setTimeout(() => {
            const center = map.getCenter();
            if (center) {
              const lat = center.lat();
              const lng = center.lng();
              console.log('Map center changed:', lat, lng);
              
              const geocoder = new window.google.maps.Geocoder();
              geocoder.geocode({ location: { lat, lng } }, (results: any, status: any) => {
                if (status === 'OK' && results && results[0]) {
                  setSelected({ 
                    lat, 
                    lng, 
                    address: results[0].formatted_address 
                  });
                } else {
                  setSelected({ 
                    lat, 
                    lng, 
                    address: `Location at ${lat.toFixed(4)}, ${lng.toFixed(4)}` 
                  });
                }
              });
            }
          }, 500);
        });

        setMapLoaded(true);
        console.log('Map initialized successfully and mapLoaded set to true.');
      } catch (error) {
        console.error('Map initialization error:', error);
        setMapLoaded(false);
      }
    };

    const loadGoogleMapsScript = () => {
      console.log('loadGoogleMapsScript called.');
      if (window.google?.maps) {
        console.log('Google Maps script already loaded.');
        if (mapRef.current) {
          initMap(mapRef.current);
        }
        return;
      }

      const existingScript = document.querySelector('script[src*="maps.googleapis.com"]');
      if (!existingScript) {
        console.log('Google Maps script not found. Appending new script.');
        const script = document.createElement('script');
        script.src = `https://maps.googleapis.com/maps/api/js?key=AIzaSyDUMzd5GLeuk4sQ85HhxcyaJQdfZpNry_Q&libraries=places&loading=async&callback=initMapCallback`;
        script.onerror = () => {
          console.error('Failed to load Google Maps script.');
          setMapLoaded(false);
        };
        document.head.appendChild(script);
      } else {
        console.log('Existing Google Maps script found. Waiting for it to load.');
        // If script exists but not loaded yet (e.g., async loading), wait for it
        // Or if it's already loaded, initMap will be called by the onload handler
        // if it hasn't been already.
        if (existingScript.readyState) { // For IE
          existingScript.onreadystatechange = function() {
            if (existingScript.readyState === "loaded" || existingScript.readyState === "complete") {
              existingScript.onreadystatechange = null;
              console.log('Existing Google Maps script ready (IE).');
              if (mapRef.current) {
                initMap(mapRef.current);
              }
            }
          };
        } else { // Others
          // We don't need to set onload here because the callback will handle it
        }
      }
    };

    const handleGoogleMapsApiLoaded = () => {
      console.log('googleMapsApiLoaded event received.');
      if (mapRef.current) {
        initMap(mapRef.current);
      }
    };

    window.addEventListener('googleMapsApiLoaded', handleGoogleMapsApiLoaded);

    if (mapRef.current) {
      console.log('mapRef.current is available. Calling loadGoogleMapsScript.');
      loadGoogleMapsScript();
    } else {
      console.log('mapRef.current is not yet available.');
    }

    // Cleanup function to prevent memory leaks if component unmounts
    return () => {
      console.log('DeliveryLocationPage unmounting. Cleaning up map instance.');
      window.removeEventListener('googleMapsApiLoaded', handleGoogleMapsApiLoaded);
      if (mapInstance) {
        setMapInstance(null);
      }
    };
  }, [mapInstance, mapRef.current]);

  const showNicknameField = !!user;

  const handleGetCurrentLocation = () => {
    if (!navigator.geolocation) {
      toast({
        title: "Geolocation not supported",
        description: "Your browser doesn't support location services.",
        variant: "destructive",
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        console.log('Got current location:', latitude, longitude);
        
        setHasLocationPermission(true);
        
        if (mapInstance) {
          const newCenter = { lat: latitude, lng: longitude };
          mapInstance.setCenter(newCenter);
          mapInstance.setZoom(16);
        }
      },
      (error) => {
        console.error('Geolocation error:', error);
        setHasLocationPermission(false);
        toast({
          title: "Location access denied",
          description: "Please enable location access or select a location on the map.",
          variant: "destructive",
        });
      }
    );
  };

  const handleConfirm = async () => {
    setNicknameError(null);

    if (!selected) {
      toast({
        title: "Please select a location.",
        variant: "destructive",
      });
      return;
    }

    if (showNicknameField && !addressNickname.trim()) {
      setNicknameError("Please provide a nickname for this address (e.g. Home, Work).");
      return;
    }

    setDeliveryLocation(selected.lat, selected.lng, selected.address);

    if (user && selected) {
      setIsSaving(true);
      try {
        const { error } = await supabase.from("addresses").insert([
          {
            profile_id: user.id,
            address_nickname: addressNickname.trim(),
            latitude: selected.lat,
            longitude: selected.lng,
            location_name: selected.address,
            is_default: false,
          },
        ]);
        if (error) {
          toast({
            title: "Could not save address",
            description: "We'll still use this location for your order.",
            variant: "destructive",
          });
        } else {
          toast({
            title: "Address Saved!",
            description: "You can now reuse this address in future orders.",
            variant: "default",
          });
        }
      } catch (err) {
        toast({
          title: "Address save error",
          description: "We'll still use this location, but it was not saved.",
          variant: "destructive",
        });
      } finally {
        setIsSaving(false);
      }
    } else {
      toast({
        title: "Location Confirmed!",
        description: selected.address,
        variant: "default",
      });
    }
    navigate("/checkout");
  };

  return (
    <div className="h-screen bg-gray-50 flex flex-col relative">
      <Header showSearch={false} />
      
      {/* Full-screen map */}
      <div className="flex-1 relative">
        <div 
          ref={mapRef}
          id="delivery-map"
          className="w-full h-full bg-gray-200"
        />
        
        {/* Fixed Pin in Center */}
        <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 z-10 pointer-events-none">
          <MapPin className="w-8 h-8 text-red-600 drop-shadow-lg" fill="currentColor" />
        </div>
        
        {/* Top Controls - Overlaid on map */}
        <div className="absolute top-4 left-4 right-4 z-20 space-y-3">
          {/* Search Box */}
          <div className="bg-white/90 backdrop-blur-sm rounded-lg p-3 shadow-lg">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
              <input
                type="text"
                placeholder="Search for a place..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-green-600 focus:border-transparent"
              />
            </div>
          </div>

          {/* Use Current Location Button */}
          <Button
            onClick={handleGetCurrentLocation}
            variant="outline"
            className="w-full bg-white/90 backdrop-blur-sm"
            size="lg"
          >
            <Navigation className="mr-2 w-5 h-5" />
            Use Current Location
          </Button>

          {/* Location Permission Banner */}
          {hasLocationPermission === false && (
            <div className="bg-orange-50/95 backdrop-blur-sm border border-orange-200 rounded-lg p-3">
              <div className="flex items-center space-x-2">
                <AlertCircle className="w-5 h-5 text-orange-600" />
                <div className="flex-1">
                  <p className="text-sm text-orange-800">Device location not enabled</p>
                </div>
                <Button
                  onClick={handleGetCurrentLocation}
                  size="sm"
                  variant="outline"
                  className="border-orange-300 text-orange-700"
                >
                  Enable
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Selected Location Display */}
        {selected && (
          <div className="absolute top-32 left-4 right-4 z-20 bg-white/95 backdrop-blur-sm rounded-lg shadow-lg p-3 border border-green-200">
            <div className="flex items-start space-x-2">
              <MapPin className="w-5 h-5 text-green-600 mt-0.5 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-green-800">Selected Location</p>
                <p className="text-xs text-green-700 break-words">{selected.address}</p>
              </div>
            </div>
          </div>
        )}

        {/* Bottom Controls - Fixed at bottom with proper spacing */}
        <div className="absolute bottom-0 left-0 right-0 z-20 p-4 space-y-3 bg-gradient-to-t from-black/20 to-transparent">
          {showNicknameField && (
            <div className="bg-white/95 backdrop-blur-sm rounded-lg p-4 shadow-lg">
              <label htmlFor="address-nickname" className="block text-sm font-medium text-gray-700 mb-2">
                Save address as <span className="text-red-600">*</span>
              </label>
              <input
                id="address-nickname"
                type="text"
                value={addressNickname}
                onChange={(e) => setAddressNickname(e.target.value)}
                placeholder="Home, Work, Mom's House"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-green-600 focus:border-transparent"
                disabled={isSaving}
              />
              {nicknameError && (
                <p className="text-xs text-red-600 mt-1">{nicknameError}</p>
              )}
            </div>
          )}
          
          <Button
            className="w-full bg-green-600 hover:bg-green-700 text-white font-semibold bg-opacity-95 backdrop-blur-sm shadow-lg"
            size="lg"
            onClick={handleConfirm}
            disabled={!selected || isSaving}
          >
            {isSaving ? "Saving..." : "Confirm Location & Proceed"}
          </Button>
          
          {/* Extra spacing for mobile devices */}
          <div className="h-4"></div>
        </div>

        {!mapLoaded && (
          <div className="absolute inset-0 bg-gray-100 flex items-center justify-center z-30">
            <div className="text-center">
              <div className="w-8 h-8 mx-auto mb-2 border-4 border-gray-300 border-t-gray-600 rounded-full animate-spin"></div>
              <p className="text-sm text-gray-600">Loading map...</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default DeliveryLocationPage;
