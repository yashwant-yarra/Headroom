package engine

import "math"

// slots follows the requests a server is holding. A request keeps its slot (a thread or a
// connection) from the moment the server starts on it until its last dependency has answered,
// so a slow dependency can use up a server that has little work of its own to do.
type slots struct {
	count float64 // requests held now
	below float64 // seconds each request waited on dependencies last tick
	rps   float64 // req/s served last tick
	full  bool    // whether the limit held requests back last tick
}

// seconds is how long a request keeps its slot.
func (s *slots) seconds(ownMs float64) float64 { return max(ownMs/1000+s.below, 1e-6) }

// admit returns the req/s that fill the slots by the end of dt.
func (s *slots) admit(limit, ownMs, dt float64) float64 {
	each := s.seconds(ownMs)
	stay := math.Exp(-dt / each) // share of the held requests still there after dt
	rps := (limit - min(s.count, limit)*stay) / (each * (1 - stay))
	if s.full {
		// Sending more slows the dependencies, which leaves fewer slots, and the other way
		// round. When calls are quicker than dt that would swing back and forth, so move only
		// part of the way from the last rate.
		rps = s.rps + (rps-s.rps)*each/(each+min(dt, tick))
	}
	return rps
}

// hold records dt seconds of serving rps.
func (s *slots) hold(rps, ownMs, dt float64) {
	each := s.seconds(ownMs)
	stay := math.Exp(-dt / each)
	s.count, s.rps = s.count*stay+rps*each*(1-stay), rps
}
